package attachments

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

// ObjectConfig says where an ObjectStore keeps its bytes: any S3-compatible bucket, in practice
// Cloudflare R2. The keys are secrets: they come from the environment and are never logged.
type ObjectConfig struct {
	// Endpoint is the service address, with its scheme: https://<account>.r2.cloudflarestorage.com.
	Endpoint        string
	Bucket          string
	AccessKeyID     string
	SecretAccessKey string
}

// ErrStoreMisconfigured is what Check returns when the service answered and said no: the bucket
// does not exist, or the keys are not accepted. A network failure is a different error.
var ErrStoreMisconfigured = errors.New("attachments: the object store refused the bucket or the keys")

// objectAPI is the few calls the store needs, so tests can stand in for the service.
type objectAPI interface {
	put(ctx context.Context, key, file string, size int64) error
	get(ctx context.Context, key string) (io.ReadCloser, error)
	remove(ctx context.Context, key string) error
	// each calls fn for every object (key and last-modified time), until fn or the listing fails.
	each(ctx context.Context, fn func(key string, modified time.Time) error) error
	check(ctx context.Context) error
}

// ObjectStore is a BlobStore in a bucket: one object per blob, named by the hex SHA-256 of its bytes.
//
// An upload is first written to a file in the scratch directory while it is hashed (the name is
// the hash, so it is only known at the end), then sent. The same bytes always go to the same
// object, so sending them again is harmless and also refreshes the object's time, which keeps a
// sweep that is running now from taking a blob somebody has just uploaded again.
type ObjectStore struct {
	api     objectAPI
	scratch string
}

// NewObjectStore connects to the bucket described by cfg. scratch is a directory for uploads on
// their way (it is made if needed).
func NewObjectStore(cfg ObjectConfig, scratch string) (*ObjectStore, error) {
	u, err := url.Parse(cfg.Endpoint)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.Path != "" && u.Path != "/" {
		return nil, errors.New("attachments: the object store endpoint must be an http(s) address without a path")
	}
	if cfg.Bucket == "" || cfg.AccessKeyID == "" || cfg.SecretAccessKey == "" {
		return nil, errors.New("attachments: the object store needs a bucket and its keys")
	}
	client, err := minio.New(u.Host, &minio.Options{
		Creds:  credentials.NewStaticV4(cfg.AccessKeyID, cfg.SecretAccessKey, ""),
		Secure: u.Scheme == "https",
		Region: "auto", // R2 has no regions; this is what it expects in the signature
	})
	if err != nil {
		return nil, errors.New("attachments: the object store client cannot be made")
	}
	return newObjectStore(minioAPI{client: client, bucket: cfg.Bucket}, scratch)
}

func newObjectStore(api objectAPI, scratch string) (*ObjectStore, error) {
	if err := os.MkdirAll(scratch, 0o700); err != nil {
		return nil, errors.New("attachments: the scratch directory cannot be created")
	}
	return &ObjectStore{api: api, scratch: scratch}, nil
}

// Check asks the service whether the bucket can be reached with these keys.
func (s *ObjectStore) Check(ctx context.Context) error { return s.api.check(ctx) }

// Put spools r to the scratch directory (hashing it), then sends it.
func (s *ObjectStore) Put(ctx context.Context, r io.Reader, max int64) (sum [32]byte, size int64, head []byte, err error) {
	name, sum, n, head, err := spool(ctx, s.scratch, r, max)
	if err != nil {
		return sum, 0, nil, err
	}
	defer os.Remove(name)
	if err := s.api.put(ctx, hex.EncodeToString(sum[:]), name, n); err != nil {
		return sum, 0, nil, fmt.Errorf("attachments: the object store did not take the file: %w", err)
	}
	return sum, n, head, nil
}

// Open streams a stored blob. A blob that is not in the bucket is fs.ErrNotExist.
func (s *ObjectStore) Open(ctx context.Context, sum [32]byte) (io.ReadCloser, error) {
	return s.api.get(ctx, hex.EncodeToString(sum[:]))
}

// Sweep deletes old objects that keep rejects. Objects that are not named like a blob are left alone.
func (s *ObjectStore) Sweep(ctx context.Context, before time.Time, keep func(sum [32]byte) (bool, error)) (int, error) {
	removed := 0
	err := s.api.each(ctx, func(key string, modified time.Time) error {
		if !blobName.MatchString(key) || modified.After(before) {
			return nil
		}
		raw, _ := hex.DecodeString(key)
		var sum [32]byte
		copy(sum[:], raw)
		ok, err := keep(sum)
		if err != nil {
			return err
		}
		if !ok {
			if err := s.api.remove(ctx, key); err != nil {
				return err
			}
			removed++
		}
		return nil
	})
	return removed, err
}

// minioAPI is objectAPI over the minio client, which speaks to any S3-compatible service.
type minioAPI struct {
	client *minio.Client
	bucket string
}

func (m minioAPI) put(ctx context.Context, key, file string, size int64) error {
	f, err := os.Open(file)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = m.client.PutObject(ctx, m.bucket, key, f, size, minio.PutObjectOptions{
		ContentType: "application/octet-stream", // what the bytes are is decided at download time
	})
	return err
}

func (m minioAPI) get(ctx context.Context, key string) (io.ReadCloser, error) {
	obj, err := m.client.GetObject(ctx, m.bucket, key, minio.GetObjectOptions{})
	if err != nil {
		return nil, mapNotFound(err)
	}
	// GetObject does not talk to the service until the first read: ask now, so a missing blob is
	// an error here and not a half-written response.
	if _, err := obj.Stat(); err != nil {
		obj.Close()
		return nil, mapNotFound(err)
	}
	return obj, nil
}

func (m minioAPI) remove(ctx context.Context, key string) error {
	return m.client.RemoveObject(ctx, m.bucket, key, minio.RemoveObjectOptions{})
}

func (m minioAPI) each(ctx context.Context, fn func(key string, modified time.Time) error) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel() // stops the listing when fn gives up early
	for o := range m.client.ListObjects(ctx, m.bucket, minio.ListObjectsOptions{Recursive: true}) {
		if o.Err != nil {
			return o.Err
		}
		if err := fn(o.Key, o.LastModified); err != nil {
			return err
		}
	}
	return nil
}

func (m minioAPI) check(ctx context.Context) error {
	ok, err := m.client.BucketExists(ctx, m.bucket)
	if err != nil {
		switch minio.ToErrorResponse(err).Code {
		case "AccessDenied", "InvalidAccessKeyId", "SignatureDoesNotMatch", "NoSuchBucket":
			return fmt.Errorf("%w (%s)", ErrStoreMisconfigured, minio.ToErrorResponse(err).Code)
		}
		return err
	}
	if !ok {
		return fmt.Errorf("%w (NoSuchBucket)", ErrStoreMisconfigured)
	}
	return nil
}

func mapNotFound(err error) error {
	switch strings.TrimSpace(minio.ToErrorResponse(err).Code) {
	case "NoSuchKey", "NotFound":
		return fmt.Errorf("attachments: blob not in the object store: %w", fs.ErrNotExist)
	}
	return err
}
