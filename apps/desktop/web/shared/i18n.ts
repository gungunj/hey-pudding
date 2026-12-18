import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { en } from "./locales/en";
import { zh } from "./locales/zh-CN";

export { en, zh };

export function language() {
  return (
    localStorage.getItem("language") ||
    (/^zh/i.test(navigator.language) ? "zh-CN" : "en")
  );
}

i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, "zh-CN": { translation: zh } },
  lng: language(),
  fallbackLng: "en",
  interpolation: { escapeValue: false },
});

export default i18n;
