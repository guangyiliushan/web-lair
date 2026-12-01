package svcprobe

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// S3 performs a real PUT → GET → DELETE round-trip against
// <endpoint>/<bucket>/web-lair-install-probe (path-style, per contract
// s3Style=path) signed with AWS SigV4. Any non-2xx fails the probe.
func S3(ctx context.Context, endpoint, bucket, accessKey, secretKey string, client *http.Client) Result {
	r := Result{Probe: "s3", Code: "WL-SVC-2"}
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	object := "web-lair-install-probe"
	body := "web-lair install probe " + fmt.Sprint(time.Now().UnixNano())
	url := strings.TrimRight(endpoint, "/") + "/" + bucket + "/" + object

	do := func(method string, bodyBytes []byte) (int, error) {
		req, err := http.NewRequestWithContext(ctx, method, url, bytes.NewReader(bodyBytes))
		if err != nil {
			return 0, err
		}
		now := time.Now().UTC()
		amzDate := now.Format("20060102T150405Z")
		dateStamp := now.Format("20060102")
		payloadHash := sha256Hex(bodyBytes)
		req.Header.Set("x-amz-content-sha256", payloadHash)
		req.Header.Set("x-amz-date", amzDate)
		sign(req, accessKey, secretKey, amzDate, dateStamp, payloadHash, "us-east-1", "s3")
		resp, err := client.Do(req)
		if err != nil {
			return 0, err
		}
		defer resp.Body.Close()
		_, _ = io.Copy(io.Discard, resp.Body)
		return resp.StatusCode, nil
	}

	putCode, err := do("PUT", []byte(body))
	if err != nil {
		r.Status = Fail
		r.Detail = "PUT: " + err.Error()
		return r
	}
	if putCode/100 != 2 {
		r.Status = Fail
		r.Detail = fmt.Sprintf("PUT %s → %d (check access key / bucket policy)", endpoint, putCode)
		return r
	}
	getCode, err := do("GET", nil)
	if err != nil || getCode != 200 {
		r.Status = Fail
		r.Detail = fmt.Sprintf("GET → %d (%v)", getCode, err)
		return r
	}
	delCode, err := do("DELETE", nil)
	if err != nil || delCode/100 != 2 {
		r.Status = Fail
		r.Detail = fmt.Sprintf("DELETE → %d (%v)", delCode, err)
		return r
	}
	r.Status = Pass
	r.Detail = "PUT/GET/DELETE ok"
	return r
}

// sign implements the SigV4 core for a single request (no session token).
func sign(req *http.Request, accessKey, secretKey, amzDate, dateStamp, payloadHash, region, service string) {
	canonicalHeaders := "host:" + req.URL.Host + "\nx-amz-content-sha256:" + payloadHash + "\nx-amz-date:" + amzDate + "\n"
	signedHeaders := "host;x-amz-content-sha256;x-amz-date"
	canonicalRequest := strings.Join([]string{
		req.Method,
		canonicalURI(req.URL.Path),
		"", // no query
		canonicalHeaders,
		signedHeaders,
		payloadHash,
	}, "\n")
	scope := strings.Join([]string{dateStamp, region, service, "aws4_request"}, "/")
	stringToSign := strings.Join([]string{
		"AWS4-HMAC-SHA256",
		amzDate,
		scope,
		sha256Hex([]byte(canonicalRequest)),
	}, "\n")
	kDate := hmacSHA256([]byte("AWS4"+secretKey), dateStamp)
	kRegion := hmacSHA256(kDate, region)
	kService := hmacSHA256(kRegion, service)
	kSigning := hmacSHA256(kService, "aws4_request")
	signature := hex.EncodeToString(hmacSHA256(kSigning, stringToSign))
	req.Header.Set("Authorization",
		"AWS4-HMAC-SHA256 Credential="+accessKey+"/"+scope+", SignedHeaders="+signedHeaders+", Signature="+signature)
}

func canonicalURI(path string) string {
	if path == "" {
		return "/"
	}
	return path
}

func sha256Hex(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

func hmacSHA256(key []byte, data string) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(data))
	return mac.Sum(nil)
}
