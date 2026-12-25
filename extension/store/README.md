# Карточка расширения в Chrome Web Store, Edge Add-ons и AMO

Материалы для публикации (NP-017, NP-046). Пакеты — `release/publish/chrome/<версия>/koonapin-chrome.zip` и `release/publish/edge/<версия>/koonapin-edge.zip` из `bun run extension:build` (без поля `key`). Картинки пересобирает `bun scripts/store-assets.mjs` (Koona Pin закрыт): настоящее расширение с тестовым приложением через настоящий host.

Обновлено 25 декабря 2026 года для расширения 0.13.0 (приложение 2.35.0): добавлены правка сохранённой ссылки (описание, назначение, обоснования `scripting`, `contextMenus` и `storage`, шаги для проверяющих) и новые сочетания Alt+Shift+K и Alt+Shift+L. Отправлять после выхода приложения 2.35.0: со старым приложением окно правки просит обновить Koona Pin. Ранее (15 декабря 2026 года, 0.12.0 / 2.33.0): добавлено описание экспорта открытых вкладок окна в список `.kpin 1.1` (пункт «Share open tabs as .kpin list» в меню кнопки расширения и на странице настроек; в Safari не показывается) и обновлённые обоснования `contextMenus` и необязательного `tabs`. Ранее (18 октября 2026 года, 0.11.3 / 2.3.0): подробные описания говорят, что ссылки попадают во «Входящие» приложения, называют поиск с фильтрами (всё, «Входящие», «Избранное») и коротко — что умеет приложение: режим чтения, «Почитать» и ленты (RSS, Atom, JSON Feed), которые приложение загружает само; в обосновании `alarms` исправлена частота: приложение узнаёт о браузере каждые 30 минут (`HELLO_MINUTES` в `worker.js`). С 18 октября русский — такой же перевод, как остальные языки: отдельных русского подробного описания и картинок нет.

Safari: расширение для Safari приходит внутри приложения для Mac, в каталогах его нет; эта карточка — только Chrome Web Store, Edge Add-ons и AMO.

| Поле | Chrome Web Store | Edge Add-ons |
|---|---|---|
| Видимость | решает владелец: Public или Unlisted | Public или Hidden |
| Категория | Productivity → Workflow & Planning | Productivity |
| Языки карточки | English — единственный с подробным описанием и картинками; остальные 13, русский в их числе, берут название и краткое описание из `_locales` | те же |
| Значок | 128×128 из пакета | `logo-300x300.png` |
| Скриншоты, по порядку | `en/1-save-1280x800.png`, `en/2-edit-1280x800.png`, `en/3-search-1280x800.png`, `en/4-library-1280x800.png` | те же |
| Малая промо-плитка 440×280 | `en/promo-440x280.png` | те же (необязательно) |
| Сайт | https://koona.app/pin/ | https://koona.app/pin/ |
| Поддержка | https://koona.app/pin/feedback | https://koona.app/pin/feedback |
| Политика конфиденциальности | https://koona.app/pin/privacy (текст — [privacy.md](privacy.md)) | та же |

Название и краткое описание (до 132 символов) каталоги берут из `_locales` пакета (`extensionName`, `extensionDescription`): они меняются только новой версией расширения.

Что на скриншотах: 1 — статья в браузере и сообщение «Saved to Koona Pin» с кнопкой «Edit» в углу после нажатия кнопки; 2 — окно правки этой ссылки: название, коллекция, теги с подсказками, заметка; 3 — быстрый поиск (Alt+Shift+K) поверх страницы, выдача по библиотеке; 4 — библиотека в приложении. Пересняты 25 декабря 2026 года; страницы настроек среди них больше нет.

## Подробное описание

**English**

```text
Koona Pin is a desktop bookmark library. This extension adds one button to your browser: click it on any page, and the page goes to the Koona Pin app on your computer, into its Inbox.

• One click saves the page's address and title. A short note in the corner of the page confirms it.
• Save to Reading: right-click a page or a link and choose "Save page to Reading" or "Save link to Reading", or press Alt+Shift+L. The article goes to the app's Reading list, to read later in reading mode, and waits in the Inbox too.
• If Koona Pin is closed, saving a page starts it in the tray.
• Alt+Shift+K searches your saved links right from the browser: all of them, the Inbox or Favorites.
• Edit a saved page without leaving the browser: its title, collection, tags and note.
• Optionally, the button shows when the page you are on is already saved, and a click opens it for editing.
• Export open tabs as a shareable .kpin 1.1 list from the button's right-click menu or extension options (optional tabs permission, requested only when you run it).
• If the app can't take a link at the moment, the link waits in the browser and is sent again by itself.

In the app you sort new links one card at a time, file them into collections and tags, and read saved articles in one calm column, without menus or banners. You can also follow sites' RSS, Atom or JSON feeds there; the app fetches them itself.

The extension works with the free Koona Pin desktop app for Windows, macOS and Linux: https://koona.app/pin/
It talks only to that app on the same computer, through the browser's native messaging. It makes no network requests and sends nothing to the developer.
```

## Вкладка Privacy (Chrome Web Store)

**Single purpose**

```text
Save the current page or a link (its address and title) to the Koona Pin desktop app on the same computer, to its Inbox or its Reading list, and search and edit the links saved there.
```

**Permission justification**

| Разрешение | Текст |
|---|---|
| `activeTab` | `When the user clicks the toolbar button, chooses «Save page to Reading» in the page's right-click menu, or presses Alt+Shift+L, the extension reads the address and title of that tab to save it. It reads no other tabs and no page content.` |
| `scripting` | `Right after the user saves a page (the toolbar button, the right-click menu or Alt+Shift+L), the extension shows a short note in the corner of that tab: saved, saved to Reading, already saved, waiting for the app, or not saved. For a page that is in the library the note has an "Edit" button, which opens the extension's own window. It runs only on that tab, through activeTab, reads nothing from the page, and the note can be turned off in the extension settings.` |
| `tabs` (optional) | `Optional, requested only when the user turns on "Show that a page is already saved" in the extension settings, or runs "Share open tabs as .kpin list" to export the current window's open tabs into a local .kpin file. When checking saved status, the extension checks each opened page address against the user's own Koona Pin library on the same computer through native messaging; turning the setting off removes the permission. When exporting open tabs, URLs stay local in the browser unless the user chooses to share the file. Nothing is sent anywhere else.` |
| `contextMenus` | `Adds "Find a link", "Edit link" and "Share open tabs as .kpin list" to the right-click menu of the extension's toolbar button, "Save page to Reading" to the right-click menu of web pages, and "Save link to Reading" to the right-click menu of links. "Find a link" opens search over the user's own Koona Pin library; "Edit link" opens the saved link of the current page for editing; "Share open tabs as .kpin list" exports the current window's web tabs as a portable .kpin file; the other two save that page or link to the Reading list of the Koona Pin app on the same computer. No other menus are changed.` |
| `nativeMessaging` | `The saved link is delivered to the Koona Pin desktop app on the same computer through native messaging. The app's installer or package registers the native host; the extension talks to nothing else.` |
| `storage` | `Links wait in local extension storage until the app confirms them, so nothing is lost while the app is unavailable. Also keeps the extension's settings and the time of the last save shown on the settings page. The addresses of links the user can open for editing (a page just saved, a link being edited) are kept in session storage (memory) until the tab or the editing window is closed.` |
| `alarms` | `Retries delivery of waiting links once a minute, and tells the app every 30 minutes that the browser is still connected.` |

Это все разрешения манифестов Chrome и Edge (`scripts/build-extension.mjs`): `activeTab`, `scripting`, `storage`, `alarms`, `nativeMessaging`, `contextMenus` и необязательное `tabs`; сочетания Alt+Shift+K и Alt+Shift+L — `commands`, разрешения не требуют. В Firefox вместо `contextMenus` — `menus` (те же пункты и ещё «Настройки» в меню кнопки) и `data_collection_permissions: none`. `unlimitedStorage` есть только в манифесте Safari (#315), в каталожных пакетах его нет.

**Remote code:** `No, I am not using remote code.`

**Data usage.** Отметить **Web history**: расширение передаёт адрес и заголовок страницы, которую пользователь сам сохраняет, — только в приложение на этом же компьютере. Остальные категории не отмечать. Отметить все три заявления: данные не продаются третьим лицам, не используются для целей, не связанных с единственным назначением, не используются для кредитных решений.

## Инструкции для проверяющих

Chrome Web Store: «Test instructions» на вкладке Privacy (учётные данные не нужны). Edge Add-ons: «Notes for certification». AMO: «Notes to Reviewer».

```text
Koona Pin is a companion extension for the Koona Pin desktop app. It saves the current page to the app's local library on the same computer through native messaging. No account or sign-in is needed, and the extension makes no network requests.

To test it with the app (Windows 11, x64):
1. Download and run the installer from https://koona.app/pin/downloads/ ("Download for Windows"). It installs per user, without administrator rights, and registers the native messaging host for Chrome and Edge.
2. Install this extension and pin its toolbar button.
3. Open any web page, for example https://example.com, and click the Koona Pin button. The button animates and a short note appears in the corner of the page: "Saved to Koona Pin". The page appears in the app's Inbox. If the app was closed, it starts in the system tray.
4. Click the button again on the same page: the note says the page is already saved, and no duplicate is created. "Edit" in the note opens a small window with the link's title, collection, tags and note; Save writes them to the app's library.
5. Open another page, right-click it and choose "Save page to Reading" (or press Alt+Shift+L). The note says "Saved to Reading", and the page appears in the app's Reading list and in Inbox. Right-clicking a link offers "Save link to Reading" for the linked page.
6. Alt+Shift+K (or "Find a link" in the button's right-click menu) opens a popup that searches the same local library.
7. Right-click the button → "Share open tabs as .kpin list" (or open Options → Bundle): grants the optional `tabs` permission when asked, and lets you download or copy a `.kpin` list of the current window's open HTTP/HTTPS tabs.
8. Right-click the button → Options: the settings page shows that the extension is connected to the app.

Without the app, clicking the button keeps the link in a local queue, and the settings page says that Koona Pin isn't installed, with a download link. This is expected.

Permissions: activeTab and scripting are used only on the tab the user saves (the button, the page's right-click menu or Alt+Shift+L), to read its address and title and to show the note. contextMenus adds "Find a link", "Edit link" and "Share open tabs as .kpin list" to the button's menu and "Save page to Reading" / "Save link to Reading" to the menus of pages and links. tabs is optional and requested only if the user turns on "Show that a page is already saved" or exports open tabs as a .kpin list. nativeMessaging talks only to the Koona Pin app on the same computer.
```

Строки про SmartScreen больше нет: установщик релиза подписан Certum (NP-041, `scripts/release-windows.mjs`).

## Firefox (AMO)

Сейчас — самостоятельное распространение (NP-018): AMO подписывает XPI («On your own»), файл и `updates.json` лежат на `koona.app/pin/firefox/`, в каталоге расширение не показано. Карточка в кабинете AMO — служебная, её видит только разработчик; тексты в ней — те же, что выше. Выставить в каталог («On this site») — отдельная сборка без `browser_specific_settings.gecko.update_url` (AMO обновляет листинговые версии сам), решение владельца.

## Порядок

1. Черновики созданы, ID записаны в `STORE_EXTENSION_IDS` (`src-tauri/src/desktop/native_host.rs`): Chrome `dedcgklilbgbieabgpklellnaccpjhpc`, Edge `ocdkndgdeagephdnlmofffbapdifhkho`. С ними установщик (`--features public-release`) разрешает host только каталожным расширениям.
2. Пакет загружен в черновик, карточка заполнена по этому файлу, инструкции для проверяющих — со ссылкой на установщик. Chrome отправлен на проверку 9 октября 2026 года (0.9.1), опубликован 10 октября: https://chromewebstore.google.com/detail/dedcgklilbgbieabgpklellnaccpjhpc. Edge Add-ons опубликовал 10 октября: https://microsoftedge.microsoft.com/addons/detail/ocdkndgdeagephdnlmofffbapdifhkho.
3. Тексты карточки и картинки можно поменять и после одобрения; краткое описание и название — только новой версией пакета (0.9.2).
4. После одобрения ссылки на карточки — в `installSources` (`src/services/capture.ts`): «Подключить браузер» показывает установку из каталога вместо режима разработчика; на сайте — кнопки и плитки (лендинг и `/downloads/`), и README. Сделано для Chrome и Edge; на сайте ссылки — `CHROME_STORE` и `EDGE_ADDONS` (`pin/src/content.mjs` в andmetoo/koona-site, копия `chromeStoreId` и `edgeStoreId` из `scripts/build-extension.mjs`), а `native_host.rs` сверяет их и ссылки приложения со `STORE_EXTENSION_IDS`. Firefox ставится со страницы загрузок koona.app (`connect.site_firefox`), пока расширения нет в каталоге AMO.
