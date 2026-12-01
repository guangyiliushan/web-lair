package svcprobe

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// PG connects, creates a probe table and drops it inside a transaction that
// is always rolled back (create-then-rollback — no persistent change).
func PG(ctx context.Context, dsn string) Result {
	r := Result{Probe: "postgres", Code: "WL-SVC-1"}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		r.Status = Fail
		r.Detail = "connect: " + err.Error()
		return r
	}
	defer conn.Close(ctx)
	tx, err := conn.Begin(ctx)
	if err != nil {
		r.Status = Fail
		r.Detail = "begin: " + err.Error()
		return r
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, "create table _wl_install_probe (id int)"); err != nil {
		r.Status = Fail
		r.Detail = "create table: " + err.Error()
		return r
	}
	if _, err := tx.Exec(ctx, "drop table _wl_install_probe"); err != nil {
		r.Status = Fail
		r.Detail = "drop table: " + err.Error()
		return r
	}
	r.Status = Pass
	r.Detail = "connect + create/rollback ok"
	return r
}

var _ = fmt.Sprintf // keep fmt for future details
