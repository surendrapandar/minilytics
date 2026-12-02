import { describe, expect, it, vi } from 'vitest';
import { allKeys, detectLang, dictFor, getLang, setLang, t, tf, type Lang } from '../src/dashboard/lib/i18n';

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

describe('language persistence', () => {
  it('survives a reload: save once, re-import, language is kept', async () => {
    // Regression test: setLang stores via savePref (JSON.stringify, so the
    // stored value is `"ja"` with quotes). The module used to read the raw
    // string back and compare it with 'ja', which never matched, so every
    // reload fell back to the browser language.
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    });
    // Browser language is English: if the saved value were ignored, the
    // re-imported module would come back as 'en', not 'ja'.
    vi.stubGlobal('navigator', { language: 'en-US' });
    try {
      vi.resetModules();
      const before = await import('../src/dashboard/lib/i18n');
      expect(before.getLang()).toBe('en');
      before.setLang('ja');
      expect(before.getLang()).toBe('ja');
      expect(store.get('ml_lang')).toBe('"ja"');
      // Simulate a page refresh: fresh module instance, same storage.
      vi.resetModules();
      const after = await import('../src/dashboard/lib/i18n');
      expect(after.getLang()).toBe('ja');
      expect(after.t('common.save')).toBe('保存');
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it('falls back to the browser language when nothing valid is stored', async () => {
    const store = new Map<string, string>([['ml_lang', '"xx"']]);
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    });
    vi.stubGlobal('navigator', { language: 'ja-JP' });
    try {
      vi.resetModules();
      const m = await import('../src/dashboard/lib/i18n');
      expect(m.getLang()).toBe('ja');
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
