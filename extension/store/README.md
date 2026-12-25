# Карточка расширения в Chrome Web Store, Edge Add-ons и AMO

Материалы для публикации (NP-017, NP-046). Пакеты — `release/publish/chrome/<версия>/koonapin-chrome.zip` и `release/publish/edge/<версия>/koonapin-edge.zip` из `bun run extension:build` (без поля `key`). Картинки пересобирает `bun scripts/store-assets.mjs` (Koona Pin закрыт): настоящее расширение с тестовым приложением через настоящий host.

Обновлено 25 декабря 2026 года для расширения 0.13.0 (приложение 2.35.0): описание, обоснования и инструкции для проверяющих написаны заново, короче и проще, описание есть на всех 14 языках; добавлены правка сохранённой ссылки (описание, назначение, обоснования `scripting`, `contextMenus` и `storage`, шаги для проверяющих) и новые сочетания Alt+Shift+K и Alt+Shift+L. Отправлять после выхода приложения 2.35.0: со старым приложением окно правки просит обновить Koona Pin. Ранее (15 декабря 2026 года, 0.12.0 / 2.33.0): добавлено описание экспорта открытых вкладок окна в список `.kpin 1.1` (пункт «Share open tabs as .kpin list» в меню кнопки расширения и на странице настроек; в Safari не показывается) и обновлённые обоснования `contextMenus` и необязательного `tabs`. Ранее (18 октября 2026 года, 0.11.3 / 2.3.0): подробные описания говорят, что ссылки попадают во «Входящие» приложения, называют поиск с фильтрами (всё, «Входящие», «Избранное») и коротко — что умеет приложение: режим чтения, «Почитать» и ленты (RSS, Atom, JSON Feed), которые приложение загружает само; в обосновании `alarms` исправлена частота: приложение узнаёт о браузере каждые 30 минут (`HELLO_MINUTES` в `worker.js`). С 18 октября русский — такой же перевод, как остальные языки: отдельных русских картинок нет.

Safari: расширение для Safari приходит внутри приложения для Mac, в каталогах его нет; эта карточка — только Chrome Web Store, Edge Add-ons и AMO.

| Поле | Chrome Web Store | Edge Add-ons |
|---|---|---|
| Видимость | решает владелец: Public или Unlisted | Public или Hidden |
| Категория | Productivity → Workflow & Planning | Productivity |
| Языки карточки | все 14: подробное описание — `descriptions/<язык>.txt`, название и краткое описание — из `_locales`, картинки общие, с английским интерфейсом | те же |
| Значок | 128×128 из пакета | `logo-300x300.png` |
| Скриншоты, по порядку | `en/1-save-1280x800.png`, `en/2-edit-1280x800.png`, `en/3-search-1280x800.png`, `en/4-library-1280x800.png` | те же |
| Малая промо-плитка 440×280 | `en/promo-440x280.png` | те же (необязательно) |
| Сайт | https://koona.app/pin/ | https://koona.app/pin/ |
| Поддержка | https://koona.app/pin/feedback | https://koona.app/pin/feedback |
| Политика конфиденциальности | https://koona.app/pin/privacy (текст — [privacy.md](privacy.md)) | та же |

Название и краткое описание (до 132 символов) каталоги берут из `_locales` пакета (`extensionName`, `extensionDescription`): они меняются только новой версией расширения.

Что на скриншотах: 1 — статья в браузере и сообщение «Saved to Koona Pin» с кнопкой «Edit» в углу после нажатия кнопки; 2 — окно правки этой ссылки: название, коллекция, теги с подсказками, заметка; 3 — быстрый поиск (Alt+Shift+K) поверх страницы, выдача по библиотеке; 4 — библиотека в приложении. Пересняты 25 декабря 2026 года; страницы настроек среди них больше нет.

## Подробное описание

По файлу на язык в [`descriptions/`](descriptions/), имена — как в `extension/src/_locales`. Источник — [`en.txt`](descriptions/en.txt), остальные 13 — его переводы: при правке английского меняются все. Названия кнопок и пунктов меню в кавычках берутся из `_locales` того же языка (`editLink`, `menuReadingPage`, `menuSearch`).

В Edge Add-ons картинки с английской карточки копируются на другие языки кнопками «Duplicate … for all languages». «Generate with AI» не нажимать: кнопка заменяет описание своим.

## Вкладка Privacy (Chrome Web Store)

**Single purpose**

```text
Save pages and links to the Koona Pin app on the same computer, and find and edit the saved ones from the browser.
```

**Permission justification**

| Разрешение | Текст |
|---|---|
| `activeTab` | `Reads the address and title of the current tab when the user saves it: with the button, the page's right-click menu or the shortcut. It does not read other tabs or the content of the page.` |
| `scripting` | `Shows a short note in the corner of the tab the user has just saved, with an "Edit" button that opens the extension's own window. The note reads nothing from the page and can be turned off in the settings.` |
| `tabs` (optional) | `Optional, asked for only when the user turns on "Show that a page is already saved" or shares the open tabs as a list. The first sends the address of each opened page to the app on the same computer, to see if it is in the library; turning it off gives the permission back. The second makes a file from the addresses and titles of the window's tabs. Nothing goes anywhere else.` |
| `contextMenus` | `Adds "Save page to Reading" to the menu of a page and "Save link to Reading" to the menu of a link. The menu of the extension's button gets "Find a link", "Edit link" and "Share open tabs as .kpin list".` |
| `nativeMessaging` | `Passes the saved links, searches and edits to the Koona Pin app on the same computer. The extension talks to nothing else and makes no network requests.` |
| `storage` | `Keeps links that wait until the app can take them, the extension's settings and the time of the last save. The addresses of links that can be opened for editing are kept only in memory, until the tab or the editing window is closed.` |
| `alarms` | `Tries the waiting links again once a minute, and tells the app every 30 minutes that the browser is still connected.` |

Это все разрешения манифестов Chrome и Edge (`scripts/build-extension.mjs`): `activeTab`, `scripting`, `storage`, `alarms`, `nativeMessaging`, `contextMenus` и необязательное `tabs`; сочетания Alt+Shift+K и Alt+Shift+L — `commands`, разрешения не требуют. В Firefox вместо `contextMenus` — `menus` (те же пункты и ещё «Настройки» в меню кнопки) и `data_collection_permissions: none`. `unlimitedStorage` есть только в манифесте Safari (#315), в каталожных пакетах его нет.

**Remote code:** `No, I am not using remote code.`

**Data usage.** Отметить **Web history**: расширение передаёт адрес и заголовок страницы, которую пользователь сам сохраняет, — только в приложение на этом же компьютере. Остальные категории не отмечать. Отметить все три заявления: данные не продаются третьим лицам, не используются для целей, не связанных с единственным назначением, не используются для кредитных решений.

## Инструкции для проверяющих

Chrome Web Store: «Test instructions» на вкладке Privacy (учётные данные не нужны). Edge Add-ons: «Notes for certification». AMO: «Notes to Reviewer».

```text
This extension works together with the Koona Pin desktop app, which keeps the user's bookmarks on the same computer. They talk through native messaging. There is no account, and the extension makes no network requests.

To test on Windows 11 (x64):
1. Install the app from https://koona.app/pin/downloads/ ("Download for Windows"). No administrator rights are needed.
2. Install the extension and pin its button.
3. Open https://example.com and click the button. A note in the corner says "Saved to Koona Pin", and the page is in the app's Inbox.
4. Click "Edit" in the note. Change the title or add a tag and press Save: the app shows the change at once.
5. Right-click another page and choose "Save page to Reading". It appears under Reading in the app. Right-clicking a link offers the same for the link.
6. Right-click the button and choose "Find a link", then type "example" to search the saved links. (Shortcut: Alt+Shift+K.)
7. Right-click the button and choose "Share open tabs as .kpin list". The browser asks for the optional "tabs" permission, then you can save the list of this window's tabs as a file.

Without the app, a saved link waits in the extension, and its settings page says that Koona Pin isn't installed. That is expected.

What the permissions are for:
- activeTab, scripting: read the address and title of the page being saved, and show the note on it.
- contextMenus: the items named above.
- storage: links that wait for the app, and the settings.
- alarms: try the waiting links again.
- nativeMessaging: talk to the app.
- tabs (optional): only for "Show that a page is already saved" in the settings, and for sharing the open tabs.
```

Короткий вариант, до 500 знаков, если поле не вмещает полный:

```text
Works with the free Koona Pin desktop app, no account needed.
1. Install the app: https://koona.app/pin/downloads/
2. Open https://example.com and click the extension's button. The page appears in the app's Inbox.
3. Click "Edit" in the message, change the title, press Save.
4. Right-click a page: "Save page to Reading".
5. Right-click the button: "Find a link", then type "example".
Without the app, links wait in the extension and its settings say the app isn't installed. That is expected.
```

Строки про SmartScreen больше нет: установщик релиза подписан Certum (NP-041, `scripts/release-windows.mjs`).

## Firefox (AMO)

Сейчас — самостоятельное распространение (NP-018): AMO подписывает XPI («On your own»), файл и `updates.json` лежат на `koona.app/pin/firefox/`, в каталоге расширение не показано. Карточка в кабинете AMO — служебная, её видит только разработчик; тексты в ней — те же, что выше. Выставить в каталог («On this site») — отдельная сборка без `browser_specific_settings.gecko.update_url` (AMO обновляет листинговые версии сам), решение владельца.

## Порядок

1. Черновики созданы, ID записаны в `STORE_EXTENSION_IDS` (`src-tauri/src/desktop/native_host.rs`): Chrome `dedcgklilbgbieabgpklellnaccpjhpc`, Edge `ocdkndgdeagephdnlmofffbapdifhkho`. С ними установщик (`--features public-release`) разрешает host только каталожным расширениям.
2. Пакет загружен в черновик, карточка заполнена по этому файлу, инструкции для проверяющих — со ссылкой на установщик. Chrome отправлен на проверку 9 октября 2026 года (0.9.1), опубликован 10 октября: https://chromewebstore.google.com/detail/dedcgklilbgbieabgpklellnaccpjhpc. Edge Add-ons опубликовал 10 октября: https://microsoftedge.microsoft.com/addons/detail/ocdkndgdeagephdnlmofffbapdifhkho.
   Обновление 0.13.0 с описаниями на 14 языках отправлено в Edge Add-ons 25 декабря 2026 года.
3. Тексты карточки и картинки можно поменять и после одобрения; краткое описание и название — только новой версией пакета (0.9.2).
4. После одобрения ссылки на карточки — в `installSources` (`src/services/capture.ts`): «Подключить браузер» показывает установку из каталога вместо режима разработчика; на сайте — кнопки и плитки (лендинг и `/downloads/`), и README. Сделано для Chrome и Edge; на сайте ссылки — `CHROME_STORE` и `EDGE_ADDONS` (`pin/src/content.mjs` в andmetoo/koona-site, копия `chromeStoreId` и `edgeStoreId` из `scripts/build-extension.mjs`), а `native_host.rs` сверяет их и ссылки приложения со `STORE_EXTENSION_IDS`. Firefox ставится со страницы загрузок koona.app (`connect.site_firefox`), пока расширения нет в каталоге AMO.
