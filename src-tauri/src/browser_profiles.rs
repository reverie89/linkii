//! Browser fingerprint profiles for anti-bot evasion.
//!
//! Each profile bundles a UA with the exact headers that browser emits,
//! making requests self-consistent and indistinguishable from real traffic.

use rand::seq::IndexedRandom;

/// A browser profile is just its header set.
#[derive(Debug, Clone)]
pub struct BrowserProfile {
    pub headers: Vec<(String, String)>,
}

// Accept headers by browser family.
const CHROME_ACCEPT: &str = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7";
const FIREFOX_ACCEPT: &str =
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8";
const SAFARI_ACCEPT: &str = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

const ACCEPT_LANGUAGES: &[&str] = &[
    "en-US,en;q=0.9",
    "en-GB,en;q=0.9",
    "en-US,en;q=0.8",
    "fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7",
    "de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7",
    "es-ES,es;q=0.9,en;q=0.8",
    "en-CA,en;q=0.9",
    "en-AU,en;q=0.9",
];

/// Build a profile from a UA + accept + fetch-headers + the COMMON set.
/// Keeps the profile table below terse and DRY (one entry per browser).
fn profile(ua: &str, accept: &str, extra: &[(&str, &str)]) -> BrowserProfile {
    let mut headers: Vec<(String, String)> = vec![
        ("User-Agent".into(), ua.into()),
        ("Accept".into(), accept.into()),
        ("Accept-Encoding".into(), "gzip, deflate, br".into()),
        ("Upgrade-Insecure-Requests".into(), "1".into()),
        ("Cache-Control".into(), "max-age=0".into()),
        ("Connection".into(), "keep-alive".into()),
    ];
    // Sec-Fetch-* headers vary by family (Chrome adds Sec-Fetch-User).
    headers.extend(extra.iter().map(|(k, v)| ((*k).into(), (*v).into())));
    BrowserProfile { headers }
}

const CHROME_FETCH: &[(&str, &str)] = &[
    ("Sec-Fetch-Dest", "document"),
    ("Sec-Fetch-Mode", "navigate"),
    ("Sec-Fetch-Site", "none"),
    ("Sec-Fetch-User", "?1"),
];

const FIREFOX_FETCH: &[(&str, &str)] = &[
    ("Sec-Fetch-Dest", "document"),
    ("Sec-Fetch-Mode", "navigate"),
    ("Sec-Fetch-Site", "none"),
];

/// The full base profile table — UA and sec-ch-ua stay self-consistent.
fn base_profiles() -> Vec<BrowserProfile> {
    vec![
        // Chrome 131 / Windows
        profile(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            CHROME_ACCEPT,
            &[
                ("sec-ch-ua", "\"Google Chrome\";v=\"131\", \"Chromium\";v=\"131\", \"Not_A Brand\";v=\"24\""),
                ("sec-ch-ua-mobile", "?0"),
                ("sec-ch-ua-platform", "\"Windows\""),
            ],
        ).with_fetch(CHROME_FETCH),
        // Chrome 131 / macOS
        profile(
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            CHROME_ACCEPT,
            &[
                ("sec-ch-ua", "\"Google Chrome\";v=\"131\", \"Chromium\";v=\"131\", \"Not_A Brand\";v=\"24\""),
                ("sec-ch-ua-mobile", "?0"),
                ("sec-ch-ua-platform", "\"macOS\""),
            ],
        ).with_fetch(CHROME_FETCH),
        // Chrome 130 / Linux
        profile(
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
            CHROME_ACCEPT,
            &[
                ("sec-ch-ua", "\"Google Chrome\";v=\"130\", \"Chromium\";v=\"130\", \"Not_A Brand\";v=\"24\""),
                ("sec-ch-ua-mobile", "?0"),
                ("sec-ch-ua-platform", "\"Linux\""),
            ],
        ).with_fetch(CHROME_FETCH),
        // Edge 131 / Windows
        profile(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
            CHROME_ACCEPT,
            &[
                ("sec-ch-ua", "\"Microsoft Edge\";v=\"131\", \"Chromium\";v=\"131\", \"Not_A Brand\";v=\"24\""),
                ("sec-ch-ua-mobile", "?0"),
                ("sec-ch-ua-platform", "\"Windows\""),
            ],
        ).with_fetch(CHROME_FETCH),
        // Edge 130 / macOS
        profile(
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0",
            CHROME_ACCEPT,
            &[
                ("sec-ch-ua", "\"Microsoft Edge\";v=\"130\", \"Chromium\";v=\"130\", \"Not_A Brand\";v=\"24\""),
                ("sec-ch-ua-mobile", "?0"),
                ("sec-ch-ua-platform", "\"macOS\""),
            ],
        ).with_fetch(CHROME_FETCH),
        // Firefox 132 / Windows
        profile(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0",
            FIREFOX_ACCEPT,
            &[],
        ).with_fetch(FIREFOX_FETCH),
        // Firefox 131 / macOS
        profile(
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:131.0) Gecko/20100101 Firefox/131.0",
            FIREFOX_ACCEPT,
            &[],
        ).with_fetch(FIREFOX_FETCH),
        // Firefox 130 / Linux
        profile(
            "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0",
            FIREFOX_ACCEPT,
            &[],
        ).with_fetch(FIREFOX_FETCH),
        // Safari 17 / macOS
        profile(
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_2_1) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15",
            SAFARI_ACCEPT,
            &[],
        ),
        // Safari 17 / iPhone (mobile UA — triggers different anti-bot paths)
        profile(
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1",
            SAFARI_ACCEPT,
            &[],
        ),
    ]
}

impl BrowserProfile {
    /// Append the family's Sec-Fetch-* headers (Chrome/Firefox; Safari has none).
    fn with_fetch(mut self, fetch: &[(&str, &str)]) -> Self {
        self.headers
            .extend(fetch.iter().map(|(k, v)| ((*k).into(), (*v).into())));
        self
    }
}

/// Pick a random base profile and randomize Accept-Language per request.
pub fn get_random_profile() -> BrowserProfile {
    let mut rng = rand::rng();
    let profiles = base_profiles();
    let base = profiles
        .choose(&mut rng)
        .expect("base_profiles is non-empty");
    let accept_language = ACCEPT_LANGUAGES
        .choose(&mut rng)
        .expect("ACCEPT_LANGUAGES is non-empty");

    let mut headers = base.headers.clone();
    headers.push(("Accept-Language".into(), (*accept_language).into()));
    BrowserProfile { headers }
}
