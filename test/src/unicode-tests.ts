import { check, equal } from './check.ts';

export function unicodeTests(): void {
	check('\\p{L} and \\p{N} match any script', /[\p{L}\p{N}]/u.test('é') && /[\p{L}\p{N}]/u.test('字') && !/[\p{L}\p{N}]/u.test('…'));
	equal('normalize decomposes', 'José'.normalize('NFD').replace(/\p{M}/gu, ''), 'Jose');
	equal('Intl formats numbers', new Intl.NumberFormat('en-US').format(1234.5), '1,234.5');
	equal('Intl segments words', [...new Intl.Segmenter('en', { granularity: 'word' }).segment('Hi there, Cosmo!')].filter((part) => part.isWordLike).length, 3);
}
