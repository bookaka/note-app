//go:build integration

package httpapi_test

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"strings"
	"testing"
	"time"
)

func tinyPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 4, 4))
	img.Set(1, 1, color.RGBA{R: 255, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

type attachmentOut struct {
	ID   string `json:"id"`
	Kind string `json:"kind"`
	Mime string `json:"mime"`
	Name string `json:"name"`
	Size int64  `json:"size"`
}

func (s sharesEnv) upload(t *testing.T, who []string, note, id, name string, body []byte) (int, attachmentOut, string) {
	t.Helper()
	resp := s.client.Do("PUT", "/v1/notes/"+note+"/attachments/"+id+"?name="+name, body, who...)
	var a attachmentOut
	if resp.Status < 300 {
		resp.JSON(t, &a)
		return resp.Status, a, ""
	}
	return resp.Status, a, errCode(t, resp)
}

func TestAttachmentsAreStoredByContentAndOnlyReadersCanDownloadThem(t *testing.T) {
	s := newSharesEnv(t)
	s.create(t, s.alice, noteA)
	s.share(t, s.alice, noteA, s.bobID, s.team)
	img, file := newUUID(t), newUUID(t)
	pic := tinyPNG(t)

	// The type comes from the bytes, not from the name or the request.
	st, a, _ := s.upload(t, s.alice, noteA, img, "photo.txt", pic)
	if st != 201 || a.Kind != "image" || a.Mime != "image/png" || a.Size != int64(len(pic)) || a.Name != "photo.txt" {
		t.Fatalf("image upload: %d %+v", st, a)
	}
	// An SVG is a file (it can carry script), and a recipient may upload.
	svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)
	st, a, _ = s.upload(t, s.bob, noteA, file, "..%2F..%2Fevil.svg", svg)
	if st != 201 || a.Kind != "file" || a.Name != "evil.svg" {
		t.Fatalf("svg upload by the recipient: %d %+v", st, a)
	}
	// Idempotent retry; other bytes under the same id are refused.
	if st, _, _ := s.upload(t, s.alice, noteA, img, "photo.png", pic); st != 200 {
		t.Errorf("same bytes again: %d", st)
	}
	if st, _, code := s.upload(t, s.alice, noteA, img, "x", []byte("other bytes")); st != 409 || code != "conflict" {
		t.Errorf("other bytes: %d %s", st, code)
	}

	// Downloads: the owner and the recipient; the image inline with its type, the file as a download.
	resp := s.client.Do("GET", "/v1/notes/"+noteA+"/attachments/"+img, nil, s.bob...)
	if resp.Status != 200 || !bytes.Equal(resp.Body, pic) || resp.Header.Get("Content-Type") != "image/png" ||
		resp.Header.Get("X-Content-Type-Options") != "nosniff" || !strings.HasPrefix(resp.Header.Get("Content-Disposition"), "inline") {
		t.Fatalf("image download: %d %v", resp.Status, resp.Header)
	}
	resp = s.client.Do("GET", "/v1/notes/"+noteA+"/attachments/"+file, nil, s.alice...)
	if resp.Status != 200 || resp.Header.Get("Content-Type") != "application/octet-stream" ||
		!strings.HasPrefix(resp.Header.Get("Content-Disposition"), "attachment") || !bytes.Equal(resp.Body, svg) {
		t.Fatalf("file download: %d %v", resp.Status, resp.Header)
	}
	var list struct{ Items []attachmentOut }
	s.client.Do("GET", "/v1/notes/"+noteA+"/attachments", nil, s.alice...).JSON(t, &list)
	if len(list.Items) != 2 {
		t.Errorf("list: %+v", list)
	}

	// The permission test of the plan: a stranger, a wrong note and a revoked recipient get 404.
	for name, who := range map[string][]string{"carol (no share)": s.carol} {
		if r := s.client.Do("GET", "/v1/notes/"+noteA+"/attachments/"+img, nil, who...); r.Status != 404 {
			t.Errorf("%s downloads: %d", name, r.Status)
		}
		if st, _, _ := s.upload(t, who, noteA, newUUID(t), "x", pic); st != 404 {
			t.Errorf("%s uploads: %d", name, st)
		}
	}
	s.create(t, s.alice, noteB)
	if r := s.client.Do("GET", "/v1/notes/"+noteB+"/attachments/"+img, nil, s.alice...); r.Status != 404 {
		t.Errorf("an attachment through another note: %d", r.Status)
	}
	s.client.Do("DELETE", "/v1/notes/"+noteA+"/shares/"+s.bobID, nil, s.alice...)
	if r := s.client.Do("GET", "/v1/notes/"+noteA+"/attachments/"+img, nil, s.bob...); r.Status != 404 {
		t.Errorf("revoked recipient downloads: %d", r.Status)
	}
	if r := s.client.Do("GET", "/v1/notes/"+noteA+"/attachments/"+img, nil); r.Status != 401 {
		t.Errorf("no token: %d", r.Status)
	}
}

func TestAttachmentLimitsAndQuota(t *testing.T) {
	s := newSharesEnv(t)
	s.create(t, s.alice, noteA)
	// A file over 25 MB stops at the limit.
	big := bytes.Repeat([]byte("x"), 25<<20+10)
	if st, _, code := s.upload(t, s.alice, noteA, newUUID(t), "big.bin", big); st != 413 || code != "payload_too_large" {
		t.Errorf("26 MB file: %d %s", st, code)
	}
	// An image over 10 MB is refused although a file of that size would be fine.
	png11 := append(tinyPNG(t), bytes.Repeat([]byte{0}, 11<<20)...)
	if st, _, code := s.upload(t, s.alice, noteA, newUUID(t), "huge.png", png11); st != 413 || code != "payload_too_large" {
		t.Errorf("11 MB image: %d %s", st, code)
	}
	if st, _, code := s.upload(t, s.alice, noteA, newUUID(t), "empty", nil); st != 400 {
		t.Errorf("empty: %d %s", st, code)
	}
	// The env's quota is 30 MB per account: two 20 MB files do not fit.
	twenty := bytes.Repeat([]byte("y"), 20<<20)
	if st, _, _ := s.upload(t, s.alice, noteA, newUUID(t), "a.bin", twenty); st != 201 {
		t.Fatalf("first 20 MB: %d", st)
	}
	other := bytes.Repeat([]byte("z"), 20<<20)
	if st, _, code := s.upload(t, s.alice, noteA, newUUID(t), "b.bin", other); st != 409 || code != "quota_exceeded" {
		t.Errorf("over the quota: %d %s", st, code)
	}
}

func TestPurgeDeletesAttachmentsAndTheSweepFreesTheirBytes(t *testing.T) {
	s := newSharesEnv(t)
	ctx := context.Background()
	s.create(t, s.alice, noteA)
	img := newUUID(t)
	pic := tinyPNG(t)
	s.upload(t, s.alice, noteA, img, "p.png", pic)

	// A recovered copy can still show the image after the note is deleted.
	s.share(t, s.alice, noteA, s.bobID, s.team)
	s.client.Do("DELETE", "/v1/notes/"+noteA, nil, s.alice...)
	resp := s.client.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": 1, "title": "late"}, s.bob...)
	var eb struct {
		Error struct {
			RecoveredNoteID string `json:"recovered_note_id"`
		} `json:"error"`
	}
	resp.JSON(t, &eb)
	if eb.Error.RecoveredNoteID == "" {
		t.Fatalf("no recovered copy: %d %s", resp.Status, resp.Body)
	}
	if r := s.client.Do("GET", "/v1/notes/"+eb.Error.RecoveredNoteID+"/attachments/"+img, nil, s.bob...); r.Status != 200 || !bytes.Equal(r.Body, pic) {
		t.Errorf("the copy's image: %d", r.Status)
	}

	// Purge the original: its rows go; the bytes stay while the copy still points at them.
	if r := s.client.Do("DELETE", "/v1/notes/"+noteA+"/permanent", nil, s.alice...); r.Status != 204 {
		t.Fatalf("purge: %d", r.Status)
	}
	var n int
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM attachments WHERE note_id = $1`, noteA).Scan(&n); err != nil || n != 0 {
		t.Fatalf("rows after purge: %d %v", n, err)
	}
	if removed, err := s.attach.Sweep(ctx, time.Now().Add(2*time.Hour)); err != nil || removed != 0 {
		t.Fatalf("the copy still needs the bytes: removed %d %v", removed, err)
	}
	// Purge the copy too: now the sweep frees the bytes (not before the grace period).
	if r := s.client.Do("DELETE", "/v1/notes/"+eb.Error.RecoveredNoteID+"/permanent", nil, s.bob...); r.Status != 204 {
		t.Fatalf("purge the copy: %d", r.Status)
	}
	if removed, _ := s.attach.Sweep(ctx, time.Now()); removed != 0 {
		t.Errorf("swept within the grace period: %d", removed)
	}
	if removed, err := s.attach.Sweep(ctx, time.Now().Add(2*time.Hour)); err != nil || removed != 1 {
		t.Errorf("sweep after purge: removed %d %v", removed, err)
	}
}
