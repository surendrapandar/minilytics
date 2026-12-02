import { describe, expect, it } from 'vitest';
import { allKeys, detectLang, dictFor, setLang, t, tf, type Lang } from '../src/dashboard/lib/i18n';

const LANGS: Lang[] = ['en', 'zh', 'ja', 'ko', 'fr', 'de', 'ru'];

describe('i18n dictionaries', () => {
  it('every language defines every key, with a non-empty value', () => {
    const keys = allKeys();
    expect(keys.length).toBeGreaterThan(150);
    for (const lang of LANGS) {
      const dict = dictFor(lang);
      for (const key of keys) {
        expect(dict[key], `${lang} is missing ${key}`).toBeTruthy();
      }
      // No extra keys that English does not have (they would never be translated back).
      for (const key of Object.keys(dict)) {
        expect(keys, `${lang} has an extra key ${key}`).toContain(key);
      }
    }
  });

  it('placeholders match across languages', () => {
    const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
    for (const key of allKeys()) {
      const base = ph(dictFor('en')[key]);
      for (const lang of LANGS) {
        expect(ph(dictFor(lang)[key]), `${lang}:${key}`).toBe(base);
      }
    }
  });

  it('bold **markers** are balanced in every language', () => {
    // ConnectAI renders **...** as <strong>; an unbalanced marker would leak literally.
    for (const lang of LANGS) {
      const dict = dictFor(lang);
      for (const key of allKeys()) {
        const count = (dict[key].match(/\*\*/g) || []).length;
        expect(count % 2, `${lang}:${key} has unbalanced ** markers`).toBe(0);
      }
    }
  });
});

describe('language detection', () => {
  it.each([
    ['zh-CN', 'zh'],
    ['zh-TW', 'zh'],
    ['ja-JP', 'ja'],
    ['ko-KR', 'ko'],
    ['fr-FR', 'fr'],
    ['de-DE', 'de'],
    ['ru-RU', 'ru'],
    ['en-US', 'en'],
    ['es-ES', 'en'],
    [null, 'en'],
    ['', 'en'],
  ])('maps %s to %s', (tag, lang) => {
    expect(detectLang(tag)).toBe(lang);
  });
});

describe('translation runtime', () => {
  it('switches language and falls back to English for unknown keys', () => {
    setLang('zh');
    expect(t('common.save')).toBe('保存');
    expect(t('login.signIn')).toBe('登录');
    expect(tf('sites.onlineNow', { n: 3 })).toBe('3 人在线');
    setLang('fr');
    expect(t('common.save')).toBe('Enregistrer');
    expect(t('no.such.key')).toBe('no.such.key');
    setLang('en');
    expect(t('common.save')).toBe('Save');
  });

  it('localises relative time per language', () => {
    setLang('de');
    expect(tf('time.minutes', { n: 5 })).toBe('vor 5 Minuten');
    setLang('ru');
    expect(tf('time.hours', { n: 2 })).toBe('2 ч. назад');
    setLang('en');
  });
});
