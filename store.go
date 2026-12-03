package main

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
)

// Store saves the calibration to a JSON file.
type Store struct {
	Path string
}

// Load reads the calibration. A missing file gives the default
// calibration and no error.
func (s *Store) Load() (Calibration, error) {
	cal := DefaultCalibration()
	data, err := os.ReadFile(s.Path)
	if errors.Is(err, fs.ErrNotExist) {
		return cal, nil
	}
	if err != nil {
		return cal, err
	}
	if err := json.Unmarshal(data, &cal); err != nil {
		return DefaultCalibration(), err
	}
	// Reuse the patch sanitiser so a hand-edited file cannot load bad values.
	prev := DefaultSession()
	next := prev
	next.Setup.Calibration = cal
	saved := sanitise(prev, next).Setup.Calibration
	saved.Suggested = clampInt(cal.Suggested, 0, 255) // server-owned, so a patch may not set it
	return saved, nil
}

// Save writes the calibration atomically.
func (s *Store) Save(cal Calibration) error {
	data, err := json.MarshalIndent(cal, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.Path), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(s.Path), ".calibration-*.json")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(append(data, '\n')); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), s.Path)
}
