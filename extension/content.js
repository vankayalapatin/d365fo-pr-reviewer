// Content scripts cannot use "import" at the top, so this only starts the real code.
import(chrome.runtime.getURL('app.js')).catch(e => console.error('D365FO PR Reviewer could not start:', e));
