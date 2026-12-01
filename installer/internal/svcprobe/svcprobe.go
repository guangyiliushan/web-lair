// Package svcprobe implements the real external-service probes of wizard
// step 3: PG create-and-rollback, S3 PUT/GET/DELETE, SMTP
// EHLO+STARTTLS. Results feed preflight/doctor with WL-SVC-* codes.
package svcprobe

import (
	"fmt"
	"net/smtp"
)

type Status string

const (
	Pass Status = "pass"
	Fail Status = "fail"
)

type Result struct {
	Probe  string `json:"probe"` // postgres|s3|smtp
	Status Status `json:"status"`
	Code   string `json:"code,omitempty"` // WL-SVC-<n>
	Detail string `json:"detail"`
}

// SMTP: EHLO, require STARTTLS capability, upgrade, QUIT.
// insecureSkipVerify exists for the offline test server; production probes
// verify certificates.
func SMTP(host string, port int, insecureSkipVerify bool) Result {
	r := Result{Probe: "smtp", Code: "WL-SVC-3"}
	addr := fmt.Sprintf("%s:%d", host, port)
	c, err := smtp.Dial(addr)
	if err != nil {
		r.Status = Fail
		r.Detail = "dial " + addr + ": " + err.Error()
		return r
	}
	defer c.Close()
	if err := c.Hello(host); err != nil {
		r.Status = Fail
		r.Detail = "EHLO: " + err.Error()
		return r
	}
	if ok, _ := c.Extension("STARTTLS"); !ok {
		r.Status = Fail
		r.Detail = "server does not advertise STARTTLS"
		return r
	}
	tlsCfg := tlsConfig(host, insecureSkipVerify)
	if err := c.StartTLS(tlsCfg); err != nil {
		r.Status = Fail
		r.Detail = "STARTTLS: " + err.Error()
		return r
	}
	r.Status = Pass
	r.Detail = "EHLO+STARTTLS ok via " + addr
	return r
}
