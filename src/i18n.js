(() => {
  'use strict';

  const picker = document.querySelector('#interface-language');
  const preferenceKey = 'tsuzuri-language-v1';
  const settings = [
    ['data-en', null],
    ['data-en-aria-label', 'aria-label'],
    ['data-en-placeholder', 'placeholder'],
    ['data-en-title', 'title'],
  ];
  const translations = [];
  for (const [marker, attribute] of settings) {
    for (const element of document.querySelectorAll('[' + marker + ']')) {
      translations.push({
        element,
        attribute,
        ja: attribute ? element.getAttribute(attribute) : element.textContent,
        en: element.getAttribute(marker),
      });
    }
  }

  let language = 'ja';
  try {
    if (localStorage.getItem(preferenceKey) === 'en') language = 'en';
  } catch {
    // The selector also works in browsers that restrict file storage.
  }

  function applyLanguage() {
    document.documentElement.lang = language;
    picker.value = language;
    for (const { element, attribute, ja, en } of translations) {
      const value = language === 'en' ? en : ja;
      if (attribute) element.setAttribute(attribute, value);
      else element.textContent = value;
    }
  }

  window.editorI18n = {
    get language() { return language; },
    text(ja, en) { return language === 'en' ? en : ja; },
  };

  applyLanguage();
  picker.addEventListener('change', () => {
    const selected = picker.value === 'en' ? 'en' : 'ja';
    if (selected === language) return;
    language = selected;
    applyLanguage();
    try {
      localStorage.setItem(preferenceKey, language);
    } catch {
      // The selected language stays active for this session.
    }
    document.dispatchEvent(new Event('editor:language'));
  });
})();
