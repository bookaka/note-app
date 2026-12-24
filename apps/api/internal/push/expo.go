package push

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Expo is Expo's push service (https://docs.expo.dev/push-notifications/sending-notifications/).
type Expo struct {
	BaseURL     string // empty = https://exp.host
	AccessToken string // secret; only when the Expo project has "enhanced push security" on
	Client      *http.Client
}

type expoResult struct {
	Status  string `json:"status"`
	ID      string `json:"id"`
	Details struct {
		Error string `json:"error"`
	} `json:"details"`
}

func (r expoResult) outcome() Outcome {
	switch {
	case r.Status == "ok":
		return Outcome{Ticket: r.ID}
	case r.Details.Error == "DeviceNotRegistered":
		return Outcome{Gone: true, Err: r.Details.Error}
	case r.Details.Error == "":
		return Outcome{Err: "unknown"}
	}
	return Outcome{Err: r.Details.Error}
}

func (e Expo) post(ctx context.Context, path string, in, out any) error {
	raw, err := json.Marshal(in)
	if err != nil {
		return err
	}
	base := strings.TrimRight(e.BaseURL, "/")
	if base == "" {
		base = "https://exp.host"
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/--/api/v2/push/"+path, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if e.AccessToken != "" {
		req.Header.Set("Authorization", "Bearer "+e.AccessToken)
	}
	client := e.Client
	if client == nil {
		client = http.DefaultClient
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return err
	}
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("expo push: status %d", res.StatusCode)
	}
	return json.Unmarshal(body, out)
}

// Send implements PhoneSender.
func (e Expo) Send(ctx context.Context, messages []PhoneMessage) ([]Outcome, error) {
	var answer struct {
		Data []expoResult `json:"data"`
	}
	if err := e.post(ctx, "send", messages, &answer); err != nil {
		return nil, err
	}
	out := make([]Outcome, len(answer.Data))
	for i, r := range answer.Data {
		out[i] = r.outcome()
	}
	return out, nil
}

// Receipts implements PhoneSender.
func (e Expo) Receipts(ctx context.Context, tickets []string) (map[string]Outcome, error) {
	var answer struct {
		Data map[string]expoResult `json:"data"`
	}
	if err := e.post(ctx, "getReceipts", map[string][]string{"ids": tickets}, &answer); err != nil {
		return nil, err
	}
	out := make(map[string]Outcome, len(answer.Data))
	for id, r := range answer.Data {
		out[id] = r.outcome()
	}
	return out, nil
}
