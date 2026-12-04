import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from 'obsidian-test-mocks/obsidian';
import BasesViewCheckpointsPlugin from '../src/main';
import { bindPro } from '../src/pro';
import { changedKeys, compareCheckpoint, restoreCheckpoint, saveCheckpoint, viewNames } from '../src/basefile';
import manifest from '../manifest.json';

afterEach(() => { bindPro(null); vi.restoreAllMocks(); });

function saved(text: string, view: string) {
	const result = saveCheckpoint(text, 'x.base', view);
	if (!result.ok) throw new Error(result.reason);
	return result.checkpoint;
}

describe('review defects', () => {
	it('refuses a restore that would break a YAML alias of another view, without a throw', () => {
		const text = 'filters: &f\n  and:\n    - status == "open"\nviews:\n  - name: A\n    type: table\n  - name: B\n    type: table\n    filters: *f\n';
		const cp = saved(text, 'A');
		let result: ReturnType<typeof restoreCheckpoint> | undefined;
		expect(() => { result = restoreCheckpoint(text, cp); }).not.toThrow();
		expect(result?.ok).toBe(false);
	});
	it('refuses a restore when the anchor sits in the restored view', () => {
		const text = 'views:\n  - name: A\n    type: table\n    order: &o [a, b]\n  - name: B\n    type: table\n    order: *o\n';
		const cp = saved(text, 'A');
		expect(() => restoreCheckpoint(text, cp)).not.toThrow();
		expect(restoreCheckpoint(text, cp).ok).toBe(false);
	});
	it('keeps the text of the other views when it restores one view', () => {
		const long = 'file.hasTag("project") && note.status != "done" && note.priority > 2 && file.mtime > now() - "7 days"';
		const text = `views:\n  - name: A\n    type: table\n  - name: B\n    type: table\n    order: [file.name, note.status]\n    filters:\n      and:\n        - '${long}'\n`;
		const result = restoreCheckpoint(text, saved(text, 'A'));
		expect(result.ok && result.text).toBe(text);
	});
	it('keeps the CRLF line ends of the file', () => {
		const text = 'views:\r\n  - name: A\r\n    type: table\r\n  - name: B\r\n    type: table\r\n';
		const result = restoreCheckpoint(text, saved(text, 'A'));
		expect(result.ok && result.text).toBe(text);
	});
	it('refuses to save a value that the JSON plugin data cannot hold', () => {
		const result = saveCheckpoint('views:\n  - name: A\n    type: table\n    limit: .inf\n', 'x.base', 'A');
		expect(result.ok).toBe(false);
	});
	it('drops a named checkpoint without a label, so it cannot pass as a free checkpoint', async () => {
		const app = App.createConfigured__({ files: { 'x.base': 'views:\n  - name: A\n' } });
		const plugin = new BasesViewCheckpointsPlugin(app as never, manifest as never);
		vi.spyOn(plugin, 'loadData').mockResolvedValue({ named: { '["x.base","A"]': { path: 'x.base', viewName: 'A', view: { name: 'A' }, shared: {} } } });
		await plugin.loadSettings();
		expect(plugin.data.named).toEqual({});
	});
	it('checks the GitHub Sponsors state when the layout is ready, like the reference product', async () => {
		const app = App.createConfigured__({ files: {} });
		const plugin = new BasesViewCheckpointsPlugin(app as never, manifest as never);
		let ready: (() => void) | null = null;
		vi.spyOn(app.workspace, 'onLayoutReady').mockImplementation((cb: () => void) => { ready = cb; });
		await plugin.onload();
		const refresh = vi.spyOn(plugin.pro!, 'refresh').mockResolvedValue();
		expect(ready).not.toBeNull();
		ready!();
		expect(refresh).toHaveBeenCalledTimes(1);
		plugin.onunload();
	});
	it('handles UTF-8 BOM with CRLF line endings across save, compare, and restore', () => {
		const text = '\uFEFFviews:\r\n  - name: A\r\n    type: table\r\n    limit: 10\r\n  - name: B\r\n    type: table\r\n';
		expect(viewNames(text)).toEqual(['A', 'B']);
		const cp = saved(text, 'A');
		const edited = text.replace('limit: 10', 'limit: 25');
		expect(compareCheckpoint(edited, cp)).toEqual(['A.limit']);
		const restored = restoreCheckpoint(edited, cp);
		expect(restored.ok).toBe(true);
		if (restored.ok) {
			expect(restored.text.startsWith('\uFEFF')).toBe(true);
			expect(restored.text).toBe(text);
		}
	});
	it('rejects null, empty, and malformed inputs safely without throwing', () => {
		expect(viewNames('')).toBeNull();
		expect(viewNames('   \n  ')).toBeNull();
		expect(viewNames(null as unknown as string)).toBeNull();
		expect(saveCheckpoint('', 'x.base', 'A').ok).toBe(false);
		expect(saveCheckpoint('views:\n  - name: A\n', 'x.base', '').ok).toBe(false);
		expect(restoreCheckpoint('views:\n  - name: A\n', null as never).ok).toBe(false);
		expect(restoreCheckpoint('views:\n  - name: A\n', { path: 'x.base', viewName: 'A', view: [], shared: null } as never).ok).toBe(false);
		expect(compareCheckpoint('views:\n  - name: A\n', { path: 'x.base', viewName: 'A', view: null, shared: {} } as never)).toBeNull();
		expect(changedKeys(null as never, { a: 1 })).toEqual(['a']);
	});
	it('treats nested maps with different key order as unchanged', () => {
		expect(changedKeys({ cfg: { b: 2, a: 1 } }, { cfg: { a: 1, b: 2 } })).toEqual([]);
	});
	it('refuses cyclic YAML aliases without overflowing the stack', () => {
		const cyclic = 'views:\n  - &v\n    name: A\n    type: table\n    self: *v\n';
		expect(() => saveCheckpoint(cyclic, 'x.base', 'A')).not.toThrow();
		expect(saveCheckpoint(cyclic, 'x.base', 'A').ok).toBe(false);
	});
	it('normalizes Windows paths and drops malformed entries when loading settings', async () => {
		const app = App.createConfigured__({ files: { 'folder/x.base': 'views:\n  - name: A\n' } });
		const plugin = new BasesViewCheckpointsPlugin(app as never, manifest as never);
		vi.spyOn(plugin, 'loadData').mockResolvedValue({
			free: {
				win: { path: 'folder\\x.base', viewName: 'A', view: { name: 'A' }, shared: {} },
				badArray: { path: 'folder/x.base', viewName: 'B', view: ['not-a-map'], shared: {} },
			},
			named: {
				blankLabel: { path: 'folder/x.base', viewName: 'A', label: '   ', view: { name: 'A' }, shared: {} },
				good: { path: 'folder\\x.base', viewName: 'A', label: ' Weekly ', view: { name: 'A' }, shared: {} },
			},
			undo: { path: 'folder\\x.base', before: 'a', after: 'b' },
		});
		await plugin.loadSettings();
		expect(Object.values(plugin.data.free)).toHaveLength(1);
		expect(Object.values(plugin.data.free)[0]!.path).toBe('folder/x.base');
		expect(Object.values(plugin.data.named)).toHaveLength(1);
		expect(Object.values(plugin.data.named)[0]!.label).toBe('Weekly');
		expect(plugin.data.undo?.path).toBe('folder/x.base');
	});
	it('skips onLayoutReady refresh when unloaded before layout is ready', async () => {
		const app = App.createConfigured__({ files: {} });
		const plugin = new BasesViewCheckpointsPlugin(app as never, manifest as never);
		let ready: (() => void) | null = null;
		vi.spyOn(app.workspace, 'onLayoutReady').mockImplementation((cb: () => void) => { ready = cb; });
		await plugin.onload();
		const pro = plugin.pro!;
		const refresh = vi.spyOn(pro, 'refresh').mockResolvedValue();
		plugin.onunload();
		ready!();
		expect(refresh).not.toHaveBeenCalled();
	});
});
