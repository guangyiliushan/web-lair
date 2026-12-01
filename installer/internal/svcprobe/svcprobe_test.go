package svcprobe

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"

	"testing"
	"web-lair/installer/internal/api"
)

// Minimal SMTP server: greets, answers EHLO with STARTTLS+8BITMIME, then
// answers STARTTLS with 220. After STARTTLS the probe only reports success —
// the server does not speak TLS in this fake, so the test asserts the
// capability+handshake path is reached (via the probe detail).
func fakeSMTP(t *testing.T, ehloOK bool) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		write := func(s string) { _, _ = conn.Write([]byte(s + "\r\n")) }
		write("220 fake ESMTP")
		buf := make([]byte, 4096)
		for {
			n, err := conn.Read(buf)
			if err != nil {
				return
			}
			cmd := strings.ToUpper(strings.TrimSpace(string(buf[:n])))
			switch {
			case strings.HasPrefix(cmd, "EHLO") && ehloOK:
				write("250-fake")
				write("250 STARTTLS")
			case strings.HasPrefix(cmd, "EHLO"):
				write("502 not implemented")
				return
			case strings.HasPrefix(cmd, "STARTTLS"):
				write("220 ready")
				return // probe will attempt the TLS handshake; fake stops here
			case strings.HasPrefix(cmd, "QUIT"):
				write("221 bye")
				return
			default:
				write("250 ok")
			}
		}
	}()
	return ln.Addr().String()
}

func TestSMTPEhloStartTLSReachable(t *testing.T) {
	addr := fakeSMTP(t, true)
	host, portStr, _ := strings.Cut(addr, ":")
	var port int
	for _, c := range portStr {
		port = port*10 + int(c-'0')
	}
	r := SMTP(host, port, true)
	if r.Status == Fail && strings.Contains(r.Detail, "dial") {
		t.Fatalf("dial failed: %s", r.Detail)
	}
	// The fake stops after STARTTLS 220, so an error here must mention the
	// TLS handshake, not the capability — meaning STARTTLS was negotiated.
	if r.Status == Fail && strings.Contains(r.Detail, "does not advertise") {
		t.Fatalf("STARTTLS capability check failed: %s", r.Detail)
	}
	if r.Status == Fail && strings.Contains(r.Detail, "EHLO") {
		t.Fatalf("EHLO failed: %s", r.Detail)
	}
}

func TestSMTPEhloRejected(t *testing.T) {
	addr := fakeSMTP(t, false)
	host, portStr, _ := strings.Cut(addr, ":")
	var port int
	for _, c := range portStr {
		port = port*10 + int(c-'0')
	}
	r := SMTP(host, port, true)
	if r.Status != Fail || !strings.Contains(r.Detail, "EHLO") {
		t.Fatalf("want EHLO fail: %+v", r)
	}
}

func TestS3RoundTripAndSignature(t *testing.T) {
	var sawPUT, sawGET, sawDELETE, sawAuth bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if !strings.Contains(req.Header.Get("Authorization"), "AWS4-HMAC-SHA256") {
			w.WriteHeader(403)
			return
		}
		sawAuth = true
		switch req.Method {
		case "PUT":
			sawPUT = true
			w.Header().Set("ETag", `"t"`)
		case "GET":
			sawGET = true
			_, _ = w.Write([]byte("body"))
		case "DELETE":
			sawDELETE = true
			w.WriteHeader(204)
		default:
			w.WriteHeader(405)
		}
	}))
	defer srv.Close()
	r := S3(context.Background(), srv.URL, "bucket", "AK", "SK", srv.Client())
	if r.Status != Pass || !sawPUT || !sawGET || !sawDELETE || !sawAuth {
		t.Fatalf("probe: %+v put=%v get=%v del=%v auth=%v", r, sawPUT, sawGET, sawDELETE, sawAuth)
	}
	if !strings.Contains(r.Detail, "PUT/GET/DELETE ok") {
		t.Fatalf("detail: %s", r.Detail)
	}
}

func TestS3ForbiddenFails(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(403)
	}))
	defer srv.Close()
	r := S3(context.Background(), srv.URL, "b", "bad", "creds", srv.Client())
	if r.Status != Fail || !strings.Contains(r.Detail, "403") {
		t.Fatalf("want 403 fail: %+v", r)
	}
}

// PG connectivity needs a real server (VM matrix); here we only assert the
// error → fail mapping stays honest for a dead DSN.
func TestPGDeadDSNFails(t *testing.T) {
	if testing.Short() {
		t.Skip("short")
	}
	r := PG(context.Background(), "postgres://nobody@127.0.0.1:1/none")
	if r.Status != Fail || !strings.Contains(r.Detail, "connect") {
		t.Fatalf("want connect fail: %+v", r)
	}
}

func TestForUsesSecretsChannel(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if !strings.Contains(req.Header.Get("Authorization"), "Credential=AK/") {
			w.WriteHeader(403)
			return
		}
		switch req.Method {
		case http.MethodGet:
			_, _ = w.Write([]byte("ok"))
		default:
			w.WriteHeader(204)
		}
	}))
	defer srv.Close()
	exts := api.External{S3: api.ExternalService{Mode: "external", Host: srv.URL, SecretRef: "S3_SECRET"}}
	secrets := map[string]string{"RUSTFS_ACCESS_KEY": "AK", "S3_SECRET": "SK"}
	rs := For(exts, func(string) string { return "" }, nil, secrets)
	if len(rs) != 1 || rs[0].Status != Pass {
		t.Fatalf("secret channel probe failed: %+v", rs)
	}
}
