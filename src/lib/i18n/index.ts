/**
 * i18n entry point. French is the default (and only complete) language for now; to add one,
 * create a dictionary with the same keys as `fr` and switch `lang`.
 */
import type { I18nText, Lang } from '#lib/core/types.ts';
import { elementLabels, fr, runeLabels, slotLabels, statLabels } from './fr';

export const lang: Lang = 'fr';
export const t = fr;
export { elementLabels, runeLabels, slotLabels, statLabels };

/** Localized game text (item, set, spell names), falling back to French. */
export function tr(text: I18nText | undefined): string {
	if (!text) return '';
	return text[lang] ?? text.fr;
}
