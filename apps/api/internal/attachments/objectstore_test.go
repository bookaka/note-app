package attachments

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

// memAPI is an in-memory bucket for the store's own logic.
type memAPI struct {
	mu       sync.Mutex
	objects  map[string][]byte
	modified map[string]time.Time
	puts     int
}

func newMemAPI() *memAPI {
	return &memAPI{objects: map[string][]byte{}, modified: map[string]time.Time{}}
}

func (m *memAPI) put(_ context.Context, key, file string, size int64) error {
	b, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	if int64(len(b)) != size {
		return fmt.Errorf("size %d, file has %d", size, len(b))
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.objects[key], m.modified[key] = b, time.Now()
	m.puts++
	return nil
}

func (m *memAPI) get(_ context.Context, key string) (io.ReadCloser, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	b, ok := m.objects[key]
	if !ok {
		return nil, fmt.Errorf("gone: %w", fs.ErrNotExist)
	}
	return io.NopCloser(bytes.NewReader(b)), nil
}

func (m *memAPI) remove(_ context.Context, key string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.objects, key)
	delete(m.modified, key)
	return nil
}

func (m *memAPI) each(_ context.Context, fn func(string, time.Time) error) error {
	m.mu.Lock()
	keys := make([]string, 0, len(m.objects))
	for k := range m.objects {
		keys = append(keys, k)
	}
	mod := map[string]time.Time{}
	for k, v := range m.modified {
		mod[k] = v
	}
	m.mu.Unlock()
	sort.Strings(keys)
	for _, k := range keys {
		if err := fn(k, mod[k]); err != nil {
			return err
		}
	}
	return nil
}

func (m *memAPI) check(context.Context) error { return nil }

func sumOf(b []byte) [32]byte { return sha256.Sum256(b) }

// contract is what every BlobStore must do; the file store and the object store run the same checks.
func contract(t *testing.T, s BlobStore, age func(sum [32]byte, to time.Time)) {
	t.Helper()
	ctx := context.Background()
	body := []byte("\x89PNG\r\n\x1a\n some picture bytes")

	sum, size, head, err := s.Put(ctx, bytes.NewReader(body), 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	if sum != sumOf(body) || size != int64(len(body)) || !bytes.HasPrefix(body, head) || len(head) == 0 {
		t.Fatalf("Put: sum %x size %d head %q", sum, size, head)
	}
	r, err := s.Open(ctx, sum)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(r)
	r.Close()
	if !bytes.Equal(got, body) {
		t.Fatalf("read back %q", got)
	}

	// the same bytes again: the same blob
	sum2, _, _, err := s.Put(ctx, bytes.NewReader(body), 1<<20)
	if err != nil || sum2 != sum {
		t.Fatalf("second Put: %x %v", sum2, err)
	}

	// limits
	if _, _, _, err := s.Put(ctx, bytes.NewReader(make([]byte, 11)), 10); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("too large: %v", err)
	}
	if _, _, _, err := s.Put(ctx, bytes.NewReader(nil), 10); !errors.Is(err, ErrEmpty) {
		t.Fatalf("empty: %v", err)
	}

	// a blob that is not there
	if _, err := s.Open(ctx, sumOf([]byte("never stored"))); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("missing blob: %v", err)
	}

	// Sweep: only old blobs that nothing keeps
	other := []byte("another blob, kept by a row")
	oSum, _, _, _ := s.Put(ctx, bytes.NewReader(other), 1<<20)
	old := time.Now().Add(-48 * time.Hour)
	age(sum, old)
	age(oSum, old)
	n, err := s.Sweep(ctx, time.Now().Add(-24*time.Hour), func(x [32]byte) (bool, error) { return x == oSum, nil })
	if err != nil || n != 1 {
		t.Fatalf("Sweep: removed %d, %v", n, err)
	}
	if _, err := s.Open(ctx, sum); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("the unkept old blob should be gone: %v", err)
	}
	if r, err := s.Open(ctx, oSum); err != nil {
		t.Fatalf("the kept blob should stay: %v", err)
	} else {
		r.Close()
	}

	// a recent unkept blob is not taken
	fresh := []byte("uploaded a moment ago")
	fSum, _, _, _ := s.Put(ctx, bytes.NewReader(fresh), 1<<20)
	if _, err := s.Sweep(ctx, time.Now().Add(-24*time.Hour), func([32]byte) (bool, error) { return false, nil }); err != nil {
		t.Fatal(err)
	}
	if r, err := s.Open(ctx, fSum); err != nil {
		t.Fatal(err)
	} else {
		r.Close()
	}
}

func TestFSStoreContract(t *testing.T) {
	dir := t.TempDir()
	s, err := NewFSStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	contract(t, s, func(sum [32]byte, to time.Time) {
		if err := os.Chtimes(dir+"/"+hex.EncodeToString(sum[:]), to, to); err != nil {
			t.Fatal(err)
		}
	})
	// nothing is left in the scratch directory
	if left, _ := os.ReadDir(dir + "/tmp"); len(left) != 0 {
		t.Fatalf("scratch files left: %d", len(left))
	}
}

func TestObjectStoreContract(t *testing.T) {
	api := newMemAPI()
	scratch := t.TempDir()
	s, err := newObjectStore(api, scratch)
	if err != nil {
		t.Fatal(err)
	}
	contract(t, s, func(sum [32]byte, to time.Time) {
		api.mu.Lock()
		api.modified[hex.EncodeToString(sum[:])] = to
		api.mu.Unlock()
	})
	if left, _ := os.ReadDir(scratch); len(left) != 0 {
		t.Fatalf("scratch files left after uploads: %d", len(left))
	}
}

func TestObjectStoreLeavesOtherObjectsAlone(t *testing.T) {
	api := newMemAPI()
	api.objects["README.txt"] = []byte("not a blob")
	api.modified["README.txt"] = time.Now().Add(-1000 * time.Hour)
	s, _ := newObjectStore(api, t.TempDir())
	n, err := s.Sweep(context.Background(), time.Now(), func([32]byte) (bool, error) { return false, nil })
	if err != nil || n != 0 {
		t.Fatalf("Sweep: %d %v", n, err)
	}
	if _, ok := api.objects["README.txt"]; !ok {
		t.Fatal("an object that is not named like a blob was deleted")
	}
}

func TestObjectStoreKeepsNothingWhenTheUploadFails(t *testing.T) {
	scratch := t.TempDir()
	s, _ := newObjectStore(failingAPI{memAPI: newMemAPI()}, scratch)
	_, _, _, err := s.Put(context.Background(), strings.NewReader("data"), 100)
	if err == nil {
		t.Fatal("a failed upload should be an error")
	}
	if left, _ := os.ReadDir(scratch); len(left) != 0 {
		t.Fatalf("scratch files left after a failed upload: %d", len(left))
	}
}

type failingAPI struct{ *memAPI }

func (failingAPI) put(context.Context, string, string, int64) error { return errors.New("down") }

func TestNewObjectStoreChecksItsConfig(t *testing.T) {
	good := ObjectConfig{Endpoint: "https://acct.r2.cloudflarestorage.com", Bucket: "b", AccessKeyID: "k", SecretAccessKey: "s"}
	if _, err := NewObjectStore(good, t.TempDir()); err != nil {
		t.Fatalf("a good config: %v", err)
	}
	for name, mutate := range map[string]func(*ObjectConfig){
		"no scheme":  func(c *ObjectConfig) { c.Endpoint = "acct.r2.cloudflarestorage.com" },
		"a path":     func(c *ObjectConfig) { c.Endpoint = "https://x.example/bucket" },
		"no bucket":  func(c *ObjectConfig) { c.Bucket = "" },
		"no key":     func(c *ObjectConfig) { c.AccessKeyID = "" },
		"no secret":  func(c *ObjectConfig) { c.SecretAccessKey = "" },
		"ftp scheme": func(c *ObjectConfig) { c.Endpoint = "ftp://x.example" },
	} {
		c := good
		mutate(&c)
		if _, err := NewObjectStore(c, t.TempDir()); err == nil {
			t.Errorf("%s: should be refused", name)
		}
	}
}

// fakeS3 answers the few S3 calls the store makes, path style, and checks that they are signed.
type fakeS3 struct {
	mu       sync.Mutex
	bucket   string
	objects  map[string][]byte
	modified map[string]time.Time
	keyID    string
	seen     []http.Header // the headers of each upload
}

// decodeAWSChunked reads the body of an upload sent in pieces ("size;chunk-signature=...", the
// bytes, a newline, ...) up to the empty piece.
func decodeAWSChunked(b []byte) []byte {
	var out []byte
	for len(b) > 0 {
		line, rest, ok := bytes.Cut(b, []byte("\r\n"))
		if !ok {
			break
		}
		hexSize, _, _ := bytes.Cut(line, []byte(";"))
		var n int
		if _, err := fmt.Sscanf(string(hexSize), "%x", &n); err != nil || n == 0 {
			break
		}
		if n > len(rest) {
			break
		}
		out = append(out, rest[:n]...)
		b = bytes.TrimPrefix(rest[n:], []byte("\r\n"))
	}
	return out
}

func (f *fakeS3) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	auth := r.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "AWS4-HMAC-SHA256 Credential="+f.keyID+"/") || !strings.Contains(auth, "/auto/s3/aws4_request") {
		writeS3Error(w, http.StatusForbidden, "InvalidAccessKeyId")
		return
	}
	path := strings.TrimPrefix(r.URL.Path, "/")
	bucket, key, _ := strings.Cut(path, "/")
	if bucket != f.bucket {
		writeS3Error(w, http.StatusNotFound, "NoSuchBucket")
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case key == "" && r.Method == http.MethodHead:
		w.WriteHeader(http.StatusOK)
	case key == "" && r.Method == http.MethodGet && r.URL.Query().Get("list-type") == "2":
		type item struct {
			Key          string
			LastModified string
			Size         int
		}
		out := struct {
			XMLName     xml.Name `xml:"ListBucketResult"`
			Name        string
			IsTruncated bool
			KeyCount    int
			Contents    []item
		}{Name: f.bucket}
		keys := make([]string, 0, len(f.objects))
		for k := range f.objects {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			out.Contents = append(out.Contents, item{k, f.modified[k].UTC().Format("2006-01-02T15:04:05.000Z"), len(f.objects[k])})
		}
		out.KeyCount = len(out.Contents)
		w.Header().Set("Content-Type", "application/xml")
		_ = xml.NewEncoder(w).Encode(out)
	case r.Method == http.MethodPut:
		b, _ := io.ReadAll(r.Body)
		f.seen = append(f.seen, r.Header.Clone())
		if strings.HasPrefix(r.Header.Get("X-Amz-Content-Sha256"), "STREAMING-") {
			b = decodeAWSChunked(b)
		}
		f.objects[key], f.modified[key] = b, time.Now()
		w.Header().Set("ETag", `"`+fmt.Sprintf("%x", sha256.Sum256(b))[:32]+`"`)
		w.WriteHeader(http.StatusOK)
	case r.Method == http.MethodGet || r.Method == http.MethodHead:
		b, ok := f.objects[key]
		if !ok {
			writeS3Error(w, http.StatusNotFound, "NoSuchKey")
			return
		}
		w.Header().Set("ETag", `"`+fmt.Sprintf("%x", sha256.Sum256(b))[:32]+`"`)
		http.ServeContent(w, r, "", f.modified[key], bytes.NewReader(b))
	case r.Method == http.MethodDelete:
		delete(f.objects, key)
		delete(f.modified, key)
		w.WriteHeader(http.StatusNoContent)
	default:
		http.Error(w, "not handled", http.StatusNotImplemented)
	}
}

func writeS3Error(w http.ResponseWriter, status int, code string) {
	w.Header().Set("Content-Type", "application/xml")
	w.WriteHeader(status)
	fmt.Fprintf(w, `<?xml version="1.0" encoding="UTF-8"?><Error><Code>%s</Code><Message>%s</Message></Error>`, code, code)
}

// The real client, against a stand-in service: the requests are made and read the way R2 expects.
func TestObjectStoreOverHTTP(t *testing.T) {
	fake := &fakeS3{bucket: "media", objects: map[string][]byte{}, modified: map[string]time.Time{}, keyID: "AKIDTEST"}
	srv := httptest.NewServer(fake)
	defer srv.Close()
	s, err := NewObjectStore(ObjectConfig{Endpoint: srv.URL, Bucket: "media", AccessKeyID: "AKIDTEST", SecretAccessKey: "secret"}, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Check(context.Background()); err != nil {
		t.Fatalf("Check: %v", err)
	}
	contract(t, s, func(sum [32]byte, to time.Time) {
		fake.mu.Lock()
		fake.modified[hex.EncodeToString(sum[:])] = to
		fake.mu.Unlock()
	})
}

func TestObjectStoreCheckSaysWhyItRefuses(t *testing.T) {
	fake := &fakeS3{bucket: "media", objects: map[string][]byte{}, modified: map[string]time.Time{}, keyID: "AKIDTEST"}
	srv := httptest.NewServer(fake)
	defer srv.Close()
	cases := map[string]ObjectConfig{
		"wrong key":    {Endpoint: srv.URL, Bucket: "media", AccessKeyID: "OTHER", SecretAccessKey: "s"},
		"wrong bucket": {Endpoint: srv.URL, Bucket: "nope", AccessKeyID: "AKIDTEST", SecretAccessKey: "s"},
	}
	for name, cfg := range cases {
		s, err := NewObjectStore(cfg, t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		if err := s.Check(context.Background()); !errors.Is(err, ErrStoreMisconfigured) {
			t.Errorf("%s: %v", name, err)
		}
	}
	// a service that cannot be reached is not "misconfigured": the server may start and retry
	dead := httptest.NewServer(http.NotFoundHandler())
	url := dead.URL
	dead.Close()
	s, _ := NewObjectStore(ObjectConfig{Endpoint: url, Bucket: "media", AccessKeyID: "k", SecretAccessKey: "s"}, t.TempDir())
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := s.Check(ctx); err == nil || errors.Is(err, ErrStoreMisconfigured) {
		t.Errorf("an unreachable service: %v", err)
	}
}

// Over TLS, as R2 is reached: shows what the client puts on the wire, and that it still round-trips.
func TestObjectStoreOverTLS(t *testing.T) {
	fake := &fakeS3{bucket: "media", objects: map[string][]byte{}, modified: map[string]time.Time{}, keyID: "AKIDTEST"}
	srv := httptest.NewTLSServer(fake)
	defer srv.Close()
	client, err := minio.New(strings.TrimPrefix(srv.URL, "https://"), &minio.Options{
		Creds:     credentials.NewStaticV4("AKIDTEST", "secret", ""),
		Secure:    true,
		Region:    "auto",
		Transport: srv.Client().Transport,
	})
	if err != nil {
		t.Fatal(err)
	}
	s, err := newObjectStore(minioAPI{client: client, bucket: "media"}, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	contract(t, s, func(sum [32]byte, to time.Time) {
		fake.mu.Lock()
		fake.modified[hex.EncodeToString(sum[:])] = to
		fake.mu.Unlock()
	})
	fake.mu.Lock()
	defer fake.mu.Unlock()
	if len(fake.seen) == 0 {
		t.Fatal("no upload seen")
	}
	h := fake.seen[0]
	t.Logf("upload headers over TLS: x-amz-content-sha256=%q content-encoding=%q x-amz-trailer=%q x-amz-sdk-checksum-algorithm=%q",
		h.Get("X-Amz-Content-Sha256"), h.Get("Content-Encoding"), h.Get("X-Amz-Trailer"), h.Get("X-Amz-Sdk-Checksum-Algorithm"))
}
