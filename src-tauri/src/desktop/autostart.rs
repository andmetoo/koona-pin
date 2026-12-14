//! The start at sign-in (contract Р-8). The app then starts without its window, so links from the
//! browser arrive without opening it.
//!
//! Windows: the installer owns the default (NP-037). Its checkbox, ticked by default, writes the
//! same `Run` value as `tauri-plugin-autostart`, and an update leaves it as it is. The app only
//! changes it from the settings.
//!
//! Linux (Р-45, п. 10; NP-097) has no installer step that may write into the home folder: the
//! app turns it on at its first start and writes the XDG autostart entry itself — see `xdg`.
//!
//! macOS: off by default, and the person turns «Open at login» on in the settings. The app is
//! registered as a login item with `SMAppService.mainApp`, shown under System Settings → General
//! → Login Items — see `login_item`. No Launch Agent: the App Sandbox forbids writing one (App
//! Review 2.4.5(iii)), and both Mac builds behave the same.

/// Passed by the system at sign-in (Windows, Linux) and by the browser host that starts a closed
/// app to save a link; the window stays hidden.
pub const ARG: &str = "--autostart";

/// The system started the app at sign-in, or the host did for a link: the window stays hidden.
/// A Mac's login item cannot pass arguments; there the Apple event of the start says so. Asked
/// first as the setup begins (`desktop::prepare`) and remembered: the event is gone afterwards.
pub fn started_by_system() -> bool {
    static STARTED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *STARTED.get_or_init(|| {
        if std::env::args().any(|arg| arg == ARG) {
            return true;
        }
        #[cfg(target_os = "macos")]
        return login_item::opened_at_login();
        #[cfg(not(target_os = "macos"))]
        false
    })
}

/// «Open at login» on a Mac: the app itself as a login item (`SMAppService.mainApp`, macOS 13+;
/// the app needs 15). The system keeps the registration, shows it in Login Items and lets the
/// person turn it off there, so the state is always asked from the system, never kept by the app.
#[cfg(target_os = "macos")]
pub mod login_item {
    use smappservice_rs::{AppService, ServiceStatus, ServiceType};
    use std::path::{Path, PathBuf};

    fn service() -> AppService {
        AppService::new(ServiceType::MainApp)
    }

    /// On in the system, or still on through the Launch Agent of the builds before (`adopt_launch_agent`).
    pub fn is_enabled() -> bool {
        service().status() == ServiceStatus::Enabled || launch_agent().is_some()
    }

    pub fn enable() -> Result<(), String> {
        let service = service();
        match service.register() {
            Ok(()) => Ok(()),
            // Registered already, by this build or by one before it.
            Err(_) if service.status() == ServiceStatus::Enabled => Ok(()),
            Err(error) => Err(format!("SMAppService refused the login item: {error:?}")),
        }
    }

    /// Both are tried, whatever the first one answers: an old Launch Agent that cannot be
    /// removed must not leave the login item on as well.
    pub fn disable() -> Result<(), String> {
        let agent = remove_launch_agents().map_err(|error| format!("The old Launch Agent could not be removed: {error}"));
        let service = service();
        let item = match service.unregister() {
            Ok(()) => Ok(()),
            // Nothing was registered.
            Err(_) if service.status() != ServiceStatus::Enabled => Ok(()),
            Err(error) => Err(format!("SMAppService kept the login item: {error:?}")),
        };
        item.and(agent)
    }

    /// The App Sandbox (the Mac App Store build): the system sets this for every sandboxed process.
    fn sandboxed() -> bool {
        std::env::var_os("APP_SANDBOX_CONTAINER_ID").is_some()
    }

    /// The names `tauri-plugin-autostart` gave its Launch Agent's file: the product's name in the
    /// builds that shipped, the package's in case of one.
    const AGENT_NAMES: [&str; 2] = ["Koona Pin", env!("CARGO_PKG_NAME")];

    /// The Launch Agents `tauri-plugin-autostart` wrote for the builds before, in the person's
    /// `~/Library/LaunchAgents`.
    fn launch_agent_paths(home: &Path) -> [PathBuf; 2] {
        AGENT_NAMES.map(|name| home.join("Library/LaunchAgents").join(format!("{name}.plist")))
    }

    /// The Mac App Store build, started with the agent's argument: only the Launch Agent of a
    /// direct-download build does that there (a login item and the Safari extension pass none, and
    /// the browsers' host is not in that build). True when this start must end at once.
    ///
    /// The first such start is how the build learns that the person had the start at login on: it
    /// becomes the login item, once (`marker` remembers), and that start goes on, without a window.
    /// From then on «Open at login» alone decides, and the agent's starts end here: the sandbox
    /// cannot remove its file (App Review 2.4.5(iii)).
    #[cfg_attr(not(macstore), allow(dead_code))]
    pub fn ends_old_agent_start(marker: &Path) -> bool {
        match agent_start(has_agent_argument(std::env::args()), marker.exists()) {
            AgentStart::No => false,
            AgentStart::End => true,
            AgentStart::Adopt => {
                // The marker first: a login item registered without it would be registered again
                // at every login, over the person's «off». macOS itself tells the person that a
                // login item was added (System Settings → General → Login Items).
                if let Some(folder) = marker.parent() {
                    let _ = std::fs::create_dir_all(folder);
                }
                match std::fs::write(marker, b"").map_err(|error| error.to_string()).and_then(|()| enable()) {
                    Ok(()) => false,
                    Err(error) => {
                        // Nothing was registered: without the marker the next login tries again.
                        let _ = std::fs::remove_file(marker);
                        eprintln!("Keeping the start at login as a login item failed, will try again: {error}");
                        true
                    }
                }
            }
        }
    }

    /// What a start of the Mac App Store build is, by the agent's argument and the marker.
    #[derive(Debug, PartialEq)]
    enum AgentStart {
        /// Not the old agent's: the Dock, a login item, the Safari extension.
        No,
        /// The agent's first: the person's choice becomes the login item and the start goes on.
        Adopt,
        /// The agent's, after that: it ends at once.
        End,
    }

    fn agent_start(argument: bool, adopted: bool) -> AgentStart {
        match (argument, adopted) {
            (false, _) => AgentStart::No,
            (true, false) => AgentStart::Adopt,
            (true, true) => AgentStart::End,
        }
    }

    fn has_agent_argument(mut args: impl Iterator<Item = String>) -> bool {
        args.any(|arg| arg == super::ARG)
    }

    /// Ours only: it starts a program with `--autostart`. A file of that name written by anything
    /// else is left alone.
    fn is_ours(plist: &str) -> bool {
        plist.contains(&format!("<string>{}</string>", super::ARG)) && plist.contains("<key>RunAtLoad</key>")
    }

    /// The old Launch Agent, if it is still there. Never in the sandbox: its home is the app's
    /// container, and the real folder is out of reach.
    fn launch_agent() -> Option<PathBuf> {
        if sandboxed() {
            return None;
        }
        launch_agent_paths(&dirs::home_dir()?)
            .into_iter()
            .find(|path| std::fs::read_to_string(path).is_ok_and(|text| is_ours(&text)))
    }

    /// Every old agent's file, whichever name it has.
    fn remove_launch_agents() -> std::io::Result<()> {
        for _ in AGENT_NAMES {
            match launch_agent().map(std::fs::remove_file) {
                Some(Err(error)) if error.kind() != std::io::ErrorKind::NotFound => return Err(error),
                _ => {}
            }
        }
        Ok(())
    }

    /// At every start, done once in effect: whoever had the start at sign-in on through the old
    /// Launch Agent gets the login item instead, and the agent's file is removed. If the system
    /// refuses the login item (an unsigned build), the file stays and the next start tries again.
    /// Not in a debug build: it would register `target/debug` in place of the installed app.
    /// On a thread of its own: the system's answer may take a while, and the window must not wait.
    pub fn adopt_launch_agent() {
        if cfg!(debug_assertions) {
            return;
        }
        std::thread::spawn(|| {
            if launch_agent().is_none() {
                return;
            }
            match enable() {
                Ok(()) => {
                    if let Err(error) = remove_launch_agents() {
                        eprintln!("Removing the old Launch Agent failed: {error}");
                    }
                }
                Err(error) => eprintln!("Moving the start at login to a login item failed, will try again: {error}"),
            }
        });
    }

    /// `keyAEPropData` of the event that opened the app is `keyAELaunchedAsLogInItem` when the
    /// system opened it at login. The event exists only while AppKit handles it, which is inside
    /// `applicationDidFinishLaunching`: not before the event loop runs (nothing is there to read
    /// at the top of `run`), and not after. tao raises `StartCause::Init` from that very call and
    /// Tauri runs the setup hook on it, so the first line of the setup (`desktop::prepare`) is the
    /// earliest place there is. Main thread only; false at any other time.
    pub fn opened_at_login() -> bool {
        use objc2::{class, msg_send, runtime::AnyObject};
        const PROP_DATA: u32 = u32::from_be_bytes(*b"prdt");
        const LAUNCHED_AS_LOGIN_ITEM: u32 = u32::from_be_bytes(*b"lgit");
        // SAFETY: plain Foundation getters with the signatures of NSAppleEventManager and
        // NSAppleEventDescriptor; a nil receiver is checked before each next message.
        unsafe {
            let manager: *mut AnyObject = msg_send![class!(NSAppleEventManager), sharedAppleEventManager];
            if manager.is_null() {
                return false;
            }
            let event: *mut AnyObject = msg_send![manager, currentAppleEvent];
            if event.is_null() {
                return false;
            }
            let property: *mut AnyObject = msg_send![event, paramDescriptorForKeyword: PROP_DATA];
            if property.is_null() {
                return false;
            }
            let code: u32 = msg_send![property, enumCodeValue];
            code == LAUNCHED_AS_LOGIN_ITEM
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn the_old_launch_agent_is_found_by_its_name_and_its_argument() {
            // The product's name is what the shipped builds wrote (the file's name and the job's label).
            assert_eq!(
                launch_agent_paths(Path::new("/Users/anna")),
                [
                    Path::new("/Users/anna/Library/LaunchAgents/Koona Pin.plist"),
                    Path::new("/Users/anna/Library/LaunchAgents/koonapin.plist")
                ]
            );
            // The Mac App Store build knows a start made by that agent by its argument.
            let args = |list: &[&str]| list.iter().map(|arg| arg.to_string()).collect::<Vec<_>>().into_iter();
            assert!(has_agent_argument(args(&["koonapin", "--autostart"])));
            assert!(!has_agent_argument(args(&["koonapin"])));
            assert!(!has_agent_argument(args(&["koonapin", "/Users/anna/list.kpin"])));
            // Its first start is adopted, the later ones end; any other start is left alone.
            assert_eq!(agent_start(true, false), AgentStart::Adopt);
            assert_eq!(agent_start(true, true), AgentStart::End);
            assert_eq!(agent_start(false, false), AgentStart::No);
            assert_eq!(agent_start(false, true), AgentStart::No);
            // As auto-launch 0.6 wrote it.
            let ours = "<plist version=\"1.0\">\n  <dict>\n  <key>Label</key>\n  <string>koonapin</string>\n  <key>ProgramArguments</key>\n  <array><string>/Applications/Koona Pin.app/Contents/MacOS/koonapin</string><string>--autostart</string></array>\n  <key>RunAtLoad</key>\n  <true/>\n  </dict>\n</plist>";
            assert!(is_ours(ours));
            assert!(!is_ours("<plist><dict><key>RunAtLoad</key><true/></dict></plist>"));
            assert!(!is_ours(""));
        }

        #[test]
        fn outside_a_start_no_login_event_is_seen() {
            assert!(!opened_at_login());
        }
    }
}

/// The XDG autostart entry, written by the app rather than by
/// `tauri-plugin-autostart`: the plugin's entry ignores `XDG_CONFIG_HOME`, and
/// without `TryExec` an entry left behind by a removed package would start a
/// program that is gone at every sign-in. GNOME, KDE and uwsm (Hyprland in
/// Omarchy) read `~/.config/autostart`; with `TryExec` they skip the entry once
/// the program is gone.
pub mod xdg {
    use std::path::{Path, PathBuf};

    pub const FILE: &str = "koonapin.desktop";

    /// The text of the entry for this program.
    pub fn entry(program: &Path) -> String {
        let program = program.to_string_lossy();
        [
            "[Desktop Entry]".to_string(),
            "Type=Application".into(),
            "Name=Koona Pin".into(),
            "Comment=Starts Koona Pin in the background so links from the browser arrive right away".into(),
            format!("Exec={} {}", exec_argument(&program), super::ARG),
            format!("TryExec={}", escape(&program)),
            "Terminal=false".into(),
            "NoDisplay=true".into(),
            "StartupNotify=false".into(),
            "X-GNOME-Autostart-enabled=true".into(),
            String::new(),
        ]
        .join("\n")
    }

    /// One argument of `Exec`: quoted when it has a reserved character, then
    /// escaped as a string value (the Desktop Entry Specification).
    fn exec_argument(argument: &str) -> String {
        let reserved = |c: char| " \t\n\"'\\><~|&;$*?#()`".contains(c);
        let argument = argument.replace('%', "%%");
        if !argument.contains(reserved) {
            return escape(&argument);
        }
        let mut quoted = String::from("\"");
        for c in argument.chars() {
            if matches!(c, '"' | '`' | '$' | '\\') {
                quoted.push('\\');
            }
            quoted.push(c);
        }
        quoted.push('"');
        escape(&quoted)
    }

    /// A string value: `\` is written `\\`.
    fn escape(value: &str) -> String {
        value.replace('\\', "\\\\")
    }

    /// Off when the entry is gone or the desktop's own settings turned it off
    /// (`Hidden=true`, `X-GNOME-Autostart-enabled=false`), and when it is no
    /// entry at all: an empty file is what a power cut leaves of a fresh write,
    /// and the session skips it.
    pub fn enabled_in(text: &str) -> bool {
        let mut in_entry = false;
        let mut found = false;
        for line in text.lines().map(str::trim) {
            if line.starts_with('[') {
                in_entry = line == "[Desktop Entry]";
                found |= in_entry;
            } else if in_entry && (line == "Hidden=true" || line == "X-GNOME-Autostart-enabled=false") {
                return false;
            }
        }
        found
    }

    /// The file is there but the session cannot start it: empty or without an
    /// entry (a write cut short), or its `TryExec` program is gone. A file the
    /// desktop turned off is a choice, not damage.
    pub fn broken(text: &str, exists: impl Fn(&Path) -> bool) -> bool {
        let turned_off = text.lines().map(str::trim).any(|l| l == "Hidden=true" || l == "X-GNOME-Autostart-enabled=false");
        if turned_off {
            return false;
        }
        if !enabled_in(text) {
            return true;
        }
        match text.lines().map(str::trim).find_map(|l| l.strip_prefix("TryExec=")) {
            Some(program) => !exists(Path::new(&program.replace("\\\\", "\\"))),
            None => false,
        }
    }

    /// `$XDG_CONFIG_HOME/autostart/koonapin.desktop`, by default under `~/.config`.
    pub fn path() -> Option<PathBuf> {
        Some(dirs::config_dir()?.join("autostart").join(FILE))
    }

    pub fn is_enabled() -> bool {
        path()
            .and_then(|path| std::fs::read_to_string(path).ok())
            .is_some_and(|text| enabled_in(&text))
    }

    /// Written beside and renamed over, after `fsync`: a power cut leaves the
    /// old entry or the new one, never an empty file (ext4 keeps a fresh file's
    /// name before its contents).
    pub fn enable() -> std::io::Result<()> {
        use std::io::Write;
        let path = path().ok_or_else(|| std::io::Error::other("no configuration folder"))?;
        // The AppImage file itself (NP-116): the program inside lives in a mount of this start only.
        let program = crate::desktop::appimage::program()?;
        // Right after a package update the running binary is the replaced one.
        if program.to_string_lossy().ends_with(" (deleted)") {
            return Err(std::io::Error::other("the running program was replaced"));
        }
        let folder = path.parent().ok_or_else(|| std::io::Error::other("no autostart folder"))?;
        std::fs::create_dir_all(folder)?;
        let partial = folder.join(format!(".{FILE}.partial"));
        let mut file = std::fs::File::create(&partial)?;
        file.write_all(entry(&program).as_bytes())?;
        file.sync_all()?;
        std::fs::rename(&partial, &path)?;
        std::fs::File::open(folder)?.sync_all()
    }

    pub fn disable() -> std::io::Result<()> {
        match path().map(std::fs::remove_file) {
            Some(Err(error)) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }

    /// At the first start with a library the entry is written (on by default,
    /// the contract); later starts leave the person's choice alone, but mend an
    /// entry that is there and cannot start (`broken`) — turning it off removes
    /// the file, so a damaged one was meant to be on.
    /// Not in a debug build: a developer's session would start `target/debug`.
    pub fn apply_default(conn: &rusqlite::Connection) {
        const DONE: &str = "autostart_default";
        if cfg!(debug_assertions) {
            return;
        }
        if crate::db::setting(conn, DONE).is_ok() {
            let damaged = path()
                .and_then(|path| std::fs::read_to_string(path).ok())
                .is_some_and(|text| broken(&text, Path::exists));
            if damaged {
                if let Err(error) = enable() {
                    eprintln!("Mending the start with the session failed: {error}");
                }
            }
            return;
        }
        match enable() {
            Ok(()) => {
                let _ = crate::db::set_setting(conn, DONE, "linux");
            }
            Err(error) => eprintln!("Turning on the start with the session failed, will try again: {error}"),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn the_entry_starts_the_program_hidden_and_only_while_it_exists() {
            let text = entry(Path::new("/usr/bin/koonapin"));
            assert!(text.contains("\nExec=/usr/bin/koonapin --autostart\n"), "{text}");
            assert!(text.contains("\nTryExec=/usr/bin/koonapin\n"), "{text}");
            assert!(text.starts_with("[Desktop Entry]\nType=Application\n"));
            assert!(enabled_in(&text));
        }

        #[test]
        fn a_path_with_spaces_or_signs_is_quoted() {
            let text = entry(Path::new("/home/anna/Koona Pin/100%/koon$pin"));
            assert!(text.contains("\nExec=\"/home/anna/Koona Pin/100%%/koon\\\\$pin\" --autostart\n"), "{text}");
            assert!(text.contains("\nTryExec=/home/anna/Koona Pin/100%/koon$pin\n"), "{text}");
        }

        #[test]
        fn the_desktop_can_turn_it_off() {
            assert!(!enabled_in("[Desktop Entry]\nExec=koonapin\nHidden=true\n"));
            assert!(!enabled_in("[Desktop Entry]\nX-GNOME-Autostart-enabled=false\n"));
            assert!(enabled_in("[Desktop Entry]\nX-GNOME-Autostart-enabled=true\n[Other]\nHidden=true\n"));
        }

        #[test]
        fn an_empty_or_cut_entry_is_off_and_mended() {
            // A power cut right after the first start left an empty file (Debian 13, 0.3.3).
            assert!(!enabled_in(""));
            assert!(!enabled_in("Exec=/usr/bin/koonapin --autostart\n"));
            let everywhere = |_: &Path| true;
            assert!(broken("", everywhere));
            assert!(broken("[Desktop", everywhere));
            assert!(!broken(&entry(Path::new("/usr/bin/koonapin")), everywhere));
        }

        #[test]
        fn an_entry_of_a_gone_program_is_mended_and_a_turned_off_one_kept() {
            let only_usr_bin = |p: &Path| p == Path::new("/usr/bin/koonapin");
            assert!(!broken(&entry(Path::new("/usr/bin/koonapin")), only_usr_bin));
            assert!(broken(&entry(Path::new("/opt/old/koonapin")), only_usr_bin));
            assert!(!broken("[Desktop Entry]\nTryExec=/opt/old/koonapin\nHidden=true\n", only_usr_bin));
            assert!(!broken("[Desktop Entry]\nX-GNOME-Autostart-enabled=false\n", only_usr_bin));
        }
    }
}
