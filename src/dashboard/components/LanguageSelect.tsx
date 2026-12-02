import { LANGS, getLang, setLang, t, useLang, type Lang } from '../lib/i18n';

/** Language switcher: all seven languages, persisted in the browser (ml_lang). */
export function LanguageSelect({ className = '' }: { className?: string }) {
  const lang = useLang();
  return (
    <label className={`inline-flex items-center gap-1.5 ${className}`} title="Language / 语言 / 言語 / 언어 / Langue / Sprache / Язык">
      <span aria-hidden>🌐</span>
      <select
        className="input w-auto py-1.5 text-xs font-medium"
        value={lang}
        aria-label={t('common.language')}
        onChange={(e) => setLang(e.target.value as Lang)}
      >
        {LANGS.map((l) => (
          <option key={l.value} value={l.value}>
            {l.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function currentLang(): Lang {
  return getLang();
}
