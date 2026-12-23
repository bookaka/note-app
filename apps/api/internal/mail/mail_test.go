package mail

import (
	"bufio"
	"context"
	"errors"
	"io"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"strings"
	"testing"
	"time"
)

// server is a tiny SMTP server for one message; it offers no STARTTLS.
func server(t *testing.T) (int, <-chan string) {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	got := make(chan string, 1)
	go func() {
		conn, err := l.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
		r := bufio.NewReader(conn)
		say := func(s string) { _, _ = io.WriteString(conn, s+"\r\n") }
		say("220 test")
		var all strings.Builder
		data := false
		for {
			line, err := r.ReadString('\n')
			if err != nil {
				return
			}
			all.WriteString(line)
			switch {
			case data && line == ".\r\n":
				data = false
				say("250 ok")
				got <- all.String()
			case data:
			case strings.HasPrefix(line, "DATA"):
				data = true
				say("354 go")
			case strings.HasPrefix(line, "QUIT"):
				say("221 bye")
				return
			default:
				say("250 ok")
			}
		}
	}()
	return l.Addr().(*net.TCPAddr).Port, got
}

func TestSendWritesAMessageAnyMailProgramReads(t *testing.T) {
	port, got := server(t)
	s := SMTP{Host: "127.0.0.1", Port: port, From: "calmnote <no-reply@example.test>"}
	if err := s.Send(context.Background(), Message{To: "an@example.test", Subject: "Tạo tài khoản", Text: "Chào bạn,\nhttps://x.test/#/confirm/abc=\n"}); err != nil {
		t.Fatal(err)
	}
	raw := <-got
	if !strings.Contains(raw, "MAIL FROM:<no-reply@example.test>") || !strings.Contains(raw, "RCPT TO:<an@example.test>") {
		t.Errorf("envelope: %s", raw)
	}
	m, err := mail.ReadMessage(strings.NewReader(raw[strings.Index(raw, "From: "):]))
	if err != nil {
		t.Fatal(err)
	}
	subject, _ := new(mime.WordDecoder).DecodeHeader(m.Header.Get("Subject"))
	body, _ := io.ReadAll(quotedprintable.NewReader(m.Body))
	if subject != "Tạo tài khoản" || !strings.Contains(string(body), "Chào bạn,") || !strings.Contains(string(body), "https://x.test/#/confirm/abc=\r\n") {
		t.Errorf("subject %q body %q", subject, body)
	}
}

func TestAddressesThatCouldAddARecipientAreRefused(t *testing.T) {
	for _, bad := range []string{"", "a", "a@b.c, d@e.f", "a@b.c>,<d@e.f", "An <a@b.c>", "a@b.c\r\nBcc: x@y.z", `"a b"@c.d`} {
		if ValidAddress(bad) {
			t.Errorf("%q was accepted", bad)
		}
	}
	for _, good := range []string{"a@b.c", "first.last+tag@mail.example.com"} {
		if !ValidAddress(good) {
			t.Errorf("%q was refused", good)
		}
	}
}

func TestALinkIsNeverSentWithoutEncryptionToAnotherMachine(t *testing.T) {
	port, _ := server(t)
	// the name is not a loopback name, so the plain connection must be given up
	err := SMTP{Host: "127.0.0.1.", Port: port, From: "a@b.c"}.Send(context.Background(), Message{To: "a@b.c"})
	if err == nil {
		t.Fatal("sent in clear")
	}
	var dns *net.DNSError
	if !errors.Is(err, ErrNoTLS) && !errors.As(err, &dns) {
		t.Errorf("unexpected: %v", err)
	}
}
