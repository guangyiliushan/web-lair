//go:build !unix

package main

// Windows is not a v1 install target; dev machines skip the check.
func isElevated() bool { return true }
