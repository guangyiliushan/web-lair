import { describe, expect, it } from 'vitest';
import { readUploadBodies, type UploadBodySource } from './upload-bodies';

/**
 * The bounded reader is what keeps an admin batch's peak memory at
 * `limit` x MAX_UPLOAD_BYTES: every source here gates its read on a deferred
 * promise and records how many reads are outstanding, so the assertions can see
 * the real in-flight window instead of trusting the implementation's shape.
 */

interface Gate {
	active: number;
	peak: number;
}

function bodyOf(name: string): ArrayBuffer {
	return new TextEncoder().encode(name).buffer as ArrayBuffer;
}

/** Gated fake sources: each read parks until the test releases it. */
function gatedSources(names: string[], gate: Gate) {
	const releases: Array<() => void> = [];
	const sources: UploadBodySource[] = names.map((name) => ({
		name,
		arrayBuffer: async () => {
			gate.active += 1;
			gate.peak = Math.max(gate.peak, gate.active);
			const buffer = await new Promise<ArrayBuffer>((resolve) => {
				releases.push(() => resolve(bodyOf(name)));
			});
			gate.active -= 1;
			return buffer;
		}
	}));
	return { sources, releases };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Release parked reads one by one until the batch drains. */
async function drain(releases: Array<() => void>, gate: Gate): Promise<void> {
	while (gate.active > 0) {
		const release = releases.shift();
		expect(release, 'a read should be parked while work is in flight').toBeTypeOf('function');
		release?.();
		await flush();
	}
}

describe('readUploadBodies', () => {
	it('holds at most two reads in flight by default and preserves order', async () => {
		const gate: Gate = { active: 0, peak: 0 };
		const names = ['a.png', 'b.png', 'c.png', 'd.png', 'e.png'];
		const { sources, releases } = gatedSources(names, gate);

		const running = readUploadBodies(sources);
		await flush();
		// Two parked reads and no more: the third source has not started.
		expect(gate.active).toBe(2);

		await drain(releases, gate);
		const bodies = await running;

		expect(gate.peak).toBe(2);
		expect(bodies.map((body) => body.fileName)).toEqual(names);
		expect(bodies.map((body) => new TextDecoder().decode(body.bytes))).toEqual(names);
	});

	it('honors an explicit limit above the default', async () => {
		const gate: Gate = { active: 0, peak: 0 };
		const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
		const { sources, releases } = gatedSources(names, gate);

		const running = readUploadBodies(sources, { limit: 3 });
		await flush();
		expect(gate.active).toBe(3);

		await drain(releases, gate);
		const bodies = await running;

		expect(gate.peak).toBe(3);
		expect(bodies.map((body) => body.fileName)).toEqual(names);
	});

	it('clamps a limit below one to a single read', async () => {
		const gate: Gate = { active: 0, peak: 0 };
		const { sources, releases } = gatedSources(['a', 'b', 'c'], gate);

		const running = readUploadBodies(sources, { limit: 0 });
		await flush();
		expect(gate.active).toBe(1);

		await drain(releases, gate);
		const bodies = await running;

		expect(gate.peak).toBe(1);
		expect(bodies.map((body) => body.fileName)).toEqual(['a', 'b', 'c']);
	});

	it('reads nothing for an empty batch', async () => {
		const gate: Gate = { active: 0, peak: 0 };
		const { sources } = gatedSources(['a'], gate);

		await expect(readUploadBodies([])).resolves.toEqual([]);
		expect(sources[0].arrayBuffer).toBeTypeOf('function');
		expect(gate.active).toBe(0);
		expect(gate.peak).toBe(0);
	});

	it('propagates the first read error', async () => {
		const failure = new Error('body read failed');
		const unread: string[] = [];
		const sources: UploadBodySource[] = [
			{ name: 'ok.bin', arrayBuffer: async () => bodyOf('ok') },
			{
				name: 'bad.bin',
				arrayBuffer: async () => {
					throw failure;
				}
			},
			{
				name: 'unread.bin',
				arrayBuffer: async () => {
					unread.push('unread.bin');
					return bodyOf('unread');
				}
			}
		];

		await expect(readUploadBodies(sources, { limit: 1 })).rejects.toBe(failure);
		expect(unread).toEqual([]);
	});
});
