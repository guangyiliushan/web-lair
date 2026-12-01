package svcprobe

import "crypto/tls"

func tlsConfig(host string, insecureSkipVerify bool) *tls.Config {
	return &tls.Config{ServerName: host, InsecureSkipVerify: insecureSkipVerify} //nolint:gosec // flag exists for the offline test server only
}
