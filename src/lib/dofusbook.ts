/**
 * DofusBook import link. DofusBook opens a pre-filled stuff from its "Dofus-Stuffer" import page:
 *   https://www.dofusbook.net/fr/equipement/dofus-stuffer/objets?stuff=<token>
 * where the token is base64(msgpack([caracs, points, level, flags, counts, ids])):
 * - caracs, points: 51 numbers each (left at 0: DofusBook lets the player set them),
 * - level: character level, flags: 0,
 * - counts: how many item ids each of the 10 slot groups holds, in this order:
 *   cape, hat, belt, boots, amulet, rings, dofus (incl. trophies and prysmaradites), shield,
 *   weapon, pet,
 * - ids: the Ankama item ids (DofusDB uses the same ids), group after group.
 * The link opens in the player's own browser, so the stuff is saved to their own DofusBook
 * account from there. Dracorunes and exos cannot be carried: the item lines are the base ones.
 */
import type { ItemVariant, SlotKind } from '#lib/core/types.ts';

export const DOFUSBOOK_IMPORT_URL = 'https://www.dofusbook.net/fr/equipement/dofus-stuffer/objets';

const GROUPS: SlotKind[] = ['cape', 'hat', 'belt', 'boots', 'amulet', 'ring', 'dofus', 'shield', 'weapon', 'pet'];
const CARAC_COUNT = 51;

/** Minimal MessagePack encoder for what the token holds: arrays of non-negative integers. */
function msgpack(value: number | unknown[], out: number[] = []): number[] {
	if (Array.isArray(value)) {
		const n = value.length;
		if (n < 16) out.push(0x90 | n);
		else if (n < 0x10000) out.push(0xdc, n >> 8, n & 0xff);
		else out.push(0xdd, (n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);
		for (const v of value) msgpack(v as number | unknown[], out);
		return out;
	}
	const v = Math.max(0, Math.round(value));
	if (v < 0x80) out.push(v);
	else if (v < 0x100) out.push(0xcc, v);
	else if (v < 0x10000) out.push(0xcd, v >> 8, v & 0xff);
	else out.push(0xce, (v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff);
	return out;
}

function base64(bytes: number[]): string {
	let s = '';
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s);
}

export function dofusbookToken(variants: readonly ItemVariant[], level: number): string {
	const counts: number[] = [];
	const ids: number[] = [];
	for (const g of GROUPS) {
		const inGroup = variants.filter((v) => v.item.slot === g).map((v) => v.item.id);
		counts.push(inGroup.length);
		ids.push(...inGroup);
	}
	const zeros = new Array<number>(CARAC_COUNT).fill(0);
	return base64(msgpack([zeros, zeros, level, 0, counts, ids]));
}

export function dofusbookUrl(variants: readonly ItemVariant[], level: number): string {
	return `${DOFUSBOOK_IMPORT_URL}?stuff=${encodeURIComponent(dofusbookToken(variants, level))}`;
}
