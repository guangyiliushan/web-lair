import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	DEFAULT_SCHEDULES,
	isDryRun,
	seedSchedules,
	type SqlRunner
} from './ensure-job-schedules.ts';

/**
 * Pins the fresh-install scheduling contract: which jobs get a row, that the
 * row carries the site timezone, that `--dry-run` writes nothing, and that the
 * insert itself is the idempotency guard (`where not exists` + conflict
 * no-op), not a caller-side check that a concurrent deploy could race.
 */

interface Call {
	readonly text: string;
	readonly values: readonly unknown[];
}

type Row = Record<string, unknown>;
type Responder = (call: Call) => Row[];

function fakeSql(responder: Responder): { sql: SqlRunner; calls: Call[] } {
	const calls: Call[] = [];
	const sql: SqlRunner = async (strings, ...values) => {
		const call: Call = { text: strings.join('?'), values };
		calls.push(call);
		return responder(call);
	};
	return { sql, calls };
}

const JOBS = DEFAULT_SCHEDULES.map((schedule) => schedule.job);

test('the seed list is unique, five-field cron and covers the fresh-install jobs', () => {
	assert.equal(new Set(JOBS).size, JOBS.length, 'a duplicated job would insert twice');
	for (const schedule of DEFAULT_SCHEDULES) {
		assert.equal(
			schedule.cron.trim().split(/\s+/).length,
			5,
			`${schedule.job} is not a five-field cron`
		);
	}
	// Changing this list changes what a fresh install runs; make it a test diff.
	assert.deepEqual([...JOBS].sort(), [
		'ai.comment-review',
		'ai.summarize',
		'ai.translate',
		'jobs.prune',
		'links.check',
		'links.prune',
		'mail.probe',
		'orphans.purge',
		'revisions.prune',
		'subscriptions.sweep',
		'system.resources'
	]);
	// Single-operator rule: the destructive trash purge is opt-in, never seeded.
	assert.ok(!JOBS.includes('trash.purge'));
});

test('dry run reads only, and reports present vs missing per job', async () => {
	const { sql, calls } = fakeSql((call) => {
		if (call.text.includes('from options')) return [{ value: 'Asia/Shanghai' }];
		if (call.text.includes('from job_schedules')) {
			return call.values[0] === 'jobs.prune'
				? [{ cron_expr: '0 9 * * *', tz: 'Asia/Shanghai', is_enabled: false }]
				: [];
		}
		throw new Error(`dry run issued a write: ${call.text}`);
	});
	const lines: string[] = [];
	await seedSchedules(sql, { dryRun: true, log: (line) => lines.push(line) });

	assert.equal(calls.length, 1 + DEFAULT_SCHEDULES.length, 'one timezone read + one probe per job');
	assert.ok(
		calls.every((call) => !call.text.includes('insert into')),
		'dry run must never insert'
	);
	const output = lines.join('\n');
	assert.match(output, /dry-run: jobs\.prune present \(0 9 \* \* \*, Asia\/Shanghai, disabled\)/);
	assert.match(output, /dry-run: ai\.translate missing/);
});

test('live run inserts one row per default, carrying the site timezone', async () => {
	const { sql, calls } = fakeSql((call) => {
		if (call.text.includes('from options')) return [{ value: 'Asia/Shanghai' }];
		if (call.text.includes('insert into job_schedules')) return [{ id: 'seeded' }];
		throw new Error(`live run selected more than the timezone: ${call.text}`);
	});
	const lines: string[] = [];
	await seedSchedules(sql, { dryRun: false, log: (line) => lines.push(line) });

	const inserts = calls.filter((call) => call.text.includes('insert into job_schedules'));
	assert.equal(inserts.length, DEFAULT_SCHEDULES.length);
	for (const [index, insert] of inserts.entries()) {
		const schedule = DEFAULT_SCHEDULES[index]!;
		assert.equal(insert.values[0], schedule.job);
		assert.equal(insert.values[1], schedule.cron);
		assert.equal(insert.values[2], 'Asia/Shanghai');
		// The idempotency guard is the query: concurrent deploys and an
		// operator-edited cron must both end with exactly one row.
		assert.match(insert.text, /where not exists/);
		assert.match(insert.text, /on conflict \(job, cron_expr\) do nothing/);
	}
	assert.equal(
		lines.filter((line) => line.startsWith('→ inserted')).length,
		DEFAULT_SCHEDULES.length
	);
});

test('a missing, blank or non-string site timezone falls back to UTC', async () => {
	const shapes: Array<Row[] | null> = [
		null, // no options row at all
		[{}],
		[{ value: '' }],
		[{ value: 42 }]
	];
	for (const rows of shapes) {
		const { sql, calls } = fakeSql((call) => {
			if (call.text.includes('from options')) return rows ?? [];
			return [{ id: 'seeded' }];
		});
		await seedSchedules(sql, { dryRun: false, log: () => {} });
		const insert = calls.find((call) => call.text.includes('insert into job_schedules'));
		assert.equal(insert?.values[2], 'UTC', `shape ${JSON.stringify(rows)}`);
	}
});

test('an existing row is reported as left alone, never as inserted', async () => {
	const { sql } = fakeSql((call) => (call.text.includes('from options') ? [{ value: 'UTC' }] : []));
	const lines: string[] = [];
	await seedSchedules(sql, { dryRun: false, log: (line) => lines.push(line) });

	assert.equal(
		lines.filter((line) => line.includes('present (left as configured)')).length,
		DEFAULT_SCHEDULES.length
	);
	assert.equal(lines.filter((line) => line.startsWith('→ inserted')).length, 0);
});

test('only --dry-run flips the mode', () => {
	assert.equal(isDryRun([]), false);
	assert.equal(isDryRun(['node', 'scripts/ensure-job-schedules.ts']), false);
	assert.equal(isDryRun(['--dryrun']), false);
	assert.equal(isDryRun(['node', 'scripts/ensure-job-schedules.ts', '--dry-run']), true);
});
