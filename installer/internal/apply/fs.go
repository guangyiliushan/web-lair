package apply

import (
	"os"
	"path/filepath"
)

// FS abstracts the filesystem effects so the apply layer is testable.
type FS struct {
	ReadFile  func(path string) (string, error)
	WriteFile func(path, content string) error // must be atomic
	RemoveAll func(path string) error
	Stat      func(path string) (bool, error)
}

// OSFS is the real filesystem: writes are temp+fsync+rename.
func OSFS() FS {
	return FS{
		ReadFile: func(p string) (string, error) {
			b, err := os.ReadFile(p)
			if err != nil {
				return "", err
			}
			return string(b), nil
		},
		WriteFile: func(p, content string) error {
			if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
				return err
			}
			tmp := p + ".tmp"
			f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
			if err != nil {
				return err
			}
			if _, err := f.WriteString(content); err != nil {
				f.Close()
				return err
			}
			if err := f.Sync(); err != nil {
				f.Close()
				return err
			}
			if err := f.Close(); err != nil {
				return err
			}
			return os.Rename(tmp, p)
		},
		RemoveAll: os.RemoveAll,
		Stat: func(p string) (bool, error) {
			_, err := os.Stat(p)
			if os.IsNotExist(err) {
				return false, nil
			}
			return err == nil, err
		},
	}
}
