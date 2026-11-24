package httpapi

import (
	"errors"
	"fmt"
	"mime"
	"net/http"

	"github.com/gin-gonic/gin"

	"note/api/internal/attachments"
)

// Error codes of the attachment routes.
const (
	CodeQuotaExceeded = "quota_exceeded"
)

// uploadBodyLimit is the largest upload body: the 25 MB file limit (the service refuses a larger
// image or file itself; this only stops reading).
const uploadBodyLimit = attachments.MaxFileBytes + 1

func (r *Router) registerAttachments() {
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/notes/:id/attachments", Permission: NoteRead, Handler: r.listAttachments})
	r.Register(Spec{Method: http.MethodPut, Path: "/v1/notes/:id/attachments/:attachment_id", Permission: NoteWrite, Handler: r.uploadAttachment, BodyLimit: uploadBodyLimit})
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/notes/:id/attachments/:attachment_id", Permission: NoteRead, Handler: r.downloadAttachment})
}

func (r *Router) attachmentError(c *gin.Context, err error) {
	var tooBig *http.MaxBytesError
	switch {
	case errors.Is(err, attachments.ErrTooLarge), errors.As(err, &tooBig):
		Fail(c, &APIError{Status: http.StatusRequestEntityTooLarge, Code: CodePayloadTooLarge,
			Message: fmt.Sprintf("Images can be at most %d MB and other files %d MB.", attachments.MaxImageBytes>>20, attachments.MaxFileBytes>>20)})
	case errors.Is(err, attachments.ErrEmpty):
		Fail(c, ErrValidation("The file is empty."))
	case errors.Is(err, attachments.ErrConflict):
		Fail(c, ErrConflict("That attachment id already holds other bytes."))
	case errors.Is(err, attachments.ErrQuota):
		Fail(c, &APIError{Status: http.StatusConflict, Code: CodeQuotaExceeded, Message: "Your storage for attachments is full."})
	default:
		r.noteError(c, err)
	}
}

func (r *Router) listAttachments(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	list, err := r.deps.Attachments.List(c.Request.Context(), scope, c.Param("id"))
	if err != nil {
		r.attachmentError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": list})
}

func (r *Router) uploadAttachment(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	name := c.Query("name")
	if len(name) > 1000 {
		Fail(c, ErrValidation("The file name is too long."))
		return
	}
	a, created, err := r.deps.Attachments.Upload(c.Request.Context(), scope, c.Param("id"), c.Param("attachment_id"), name, c.Request.Body)
	if err != nil {
		r.attachmentError(c, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	c.JSON(status, a)
}

// downloadAttachment streams the bytes. Images go out with their sniffed type; anything else as a
// download of unknown type, so nothing uploaded can run in a browser that opens the link (A6).
func (r *Router) downloadAttachment(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	a, f, err := r.deps.Attachments.Open(c.Request.Context(), scope, c.Param("id"), c.Param("attachment_id"))
	if err != nil {
		r.attachmentError(c, err)
		return
	}
	defer f.Close()
	h := c.Writer.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "private, no-store")
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	disposition := "attachment"
	if a.Kind == "image" {
		h.Set("Content-Type", a.Mime)
		disposition = "inline"
	} else {
		h.Set("Content-Type", "application/octet-stream")
	}
	if a.Name != "" {
		h.Set("Content-Disposition", mime.FormatMediaType(disposition, map[string]string{"filename": a.Name}))
	} else {
		h.Set("Content-Disposition", disposition)
	}
	c.DataFromReader(http.StatusOK, a.Size, h.Get("Content-Type"), f, nil)
}
