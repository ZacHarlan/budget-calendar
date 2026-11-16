/**
 * Well-known subscription services, and what kind of thing each one is — so
 * "NETFLIX.COM" and "Hulu" are recognized as two video streaming services,
 * and Spotify on one card and on another as the same service twice.
 *
 * Matched on whole words of the payee's name (the bank's text as parsed, the
 * AI's merchant name, and the raw text), most specific first: "YouTube TV" is
 * video, "YouTube Music" is music; "Prime Video" is video, "Amazon Prime" a
 * shopping membership. Deliberately a fixed list: free, predictable, and
 * nothing is sent anywhere. A payee not on it is still compared with its own
 * name (same service twice), just not with others of its kind.
 */

interface KnownService {
  id: string;
  name: string;
  kind: string;
  kindLabel: string;
}

const KINDS: Record<string, string> = {
  video: 'video streaming services',
  music: 'music streaming services',
  storage: 'cloud storage plans',
  ai: 'AI assistants',
  fitnessApp: 'fitness apps',
  gym: 'gym memberships',
  news: 'news subscriptions',
  reading: 'audiobook and e-book subscriptions',
  shopping: 'shopping memberships',
  delivery: 'delivery memberships',
  meals: 'meal kits',
  gaming: 'game subscriptions',
  security: 'VPN and security subscriptions',
};

/** [id, name, kind, phrases] — phrases are lower-case words, matched whole. */
const SERVICES: [string, string, keyof typeof KINDS, string[]][] = [
  ['youtube-tv', 'YouTube TV', 'video', ['youtube tv', 'youtubetv']],
  ['youtube-music', 'YouTube Music', 'music', ['youtube music']],
  ['youtube-premium', 'YouTube Premium', 'video', ['youtube premium', 'youtube']],
  ['apple-music', 'Apple Music', 'music', ['apple music']],
  ['apple-tv', 'Apple TV+', 'video', ['apple tv', 'appletv']],
  ['apple-fitness', 'Apple Fitness+', 'fitnessApp', ['apple fitness']],
  ['apple-news', 'Apple News+', 'news', ['apple news']],
  ['icloud', 'iCloud+', 'storage', ['icloud']],
  ['prime-video', 'Prime Video', 'video', ['prime video', 'amazon video']],
  ['amazon-music', 'Amazon Music', 'music', ['amazon music']],
  ['amazon-kids', 'Amazon Kids+', 'video', ['amazon kids', 'kids plus']],
  ['kindle-unlimited', 'Kindle Unlimited', 'reading', ['kindle unlimited', 'kindle unltd']],
  ['audible', 'Audible', 'reading', ['audible']],
  ['amazon-prime', 'Amazon Prime', 'shopping', ['amazon prime', 'prime membership', 'prime member']],
  ['netflix', 'Netflix', 'video', ['netflix']],
  ['hulu', 'Hulu', 'video', ['hulu']],
  ['disney', 'Disney+', 'video', ['disney plus', 'disneyplus', 'disney']],
  ['max', 'Max', 'video', ['hbo max', 'hbomax', 'hbo', 'max com']],
  ['peacock', 'Peacock', 'video', ['peacock', 'peacocktv']],
  ['paramount', 'Paramount+', 'video', ['paramount', 'paramountplus']],
  ['espn', 'ESPN+', 'video', ['espn']],
  ['sling', 'Sling TV', 'video', ['sling']],
  ['fubo', 'Fubo', 'video', ['fubo', 'fubotv']],
  ['philo', 'Philo', 'video', ['philo']],
  ['starz', 'Starz', 'video', ['starz']],
  ['showtime', 'Showtime', 'video', ['showtime']],
  ['discovery', 'Discovery+', 'video', ['discovery plus', 'discoveryplus']],
  ['crunchyroll', 'Crunchyroll', 'video', ['crunchyroll']],
  ['roku', 'Roku', 'video', ['roku']],
  ['spotify', 'Spotify', 'music', ['spotify']],
  ['pandora', 'Pandora', 'music', ['pandora']],
  ['siriusxm', 'SiriusXM', 'music', ['siriusxm', 'sirius xm', 'sirius']],
  ['tidal', 'Tidal', 'music', ['tidal']],
  ['deezer', 'Deezer', 'music', ['deezer']],
  ['google-one', 'Google One', 'storage', ['google one', 'google storage', 'googleone']],
  ['dropbox', 'Dropbox', 'storage', ['dropbox']],
  ['onedrive', 'Microsoft 365', 'storage', ['onedrive', 'microsoft 365', 'office 365', 'msft 365']],
  ['backblaze', 'Backblaze', 'storage', ['backblaze']],
  ['chatgpt', 'ChatGPT', 'ai', ['chatgpt', 'openai']],
  ['claude', 'Claude', 'ai', ['claude ai', 'anthropic']],
  ['perplexity', 'Perplexity', 'ai', ['perplexity']],
  ['midjourney', 'Midjourney', 'ai', ['midjourney']],
  ['peloton', 'Peloton', 'fitnessApp', ['peloton']],
  ['zwift', 'Zwift', 'fitnessApp', ['zwift']],
  ['strava', 'Strava', 'fitnessApp', ['strava']],
  ['trainerroad', 'TrainerRoad', 'fitnessApp', ['trainerroad']],
  ['beachbody', 'Beachbody', 'fitnessApp', ['beachbody']],
  ['noom', 'Noom', 'fitnessApp', ['noom']],
  ['myfitnesspal', 'MyFitnessPal', 'fitnessApp', ['myfitnesspal']],
  ['whoop', 'WHOOP', 'fitnessApp', ['whoop']],
  ['ymca', 'YMCA', 'gym', ['ymca']],
  ['planet-fitness', 'Planet Fitness', 'gym', ['planet fitness', 'pf black card']],
  ['orangetheory', 'Orangetheory', 'gym', ['orangetheory', 'orange theory']],
  ['la-fitness', 'LA Fitness', 'gym', ['la fitness']],
  ['anytime-fitness', 'Anytime Fitness', 'gym', ['anytime fitness']],
  ['life-time', 'Life Time', 'gym', ['life time fitness', 'lifetime fitness', 'life time']],
  ['crunch', 'Crunch Fitness', 'gym', ['crunch fitness']],
  ['club-pilates', 'Club Pilates', 'gym', ['club pilates']],
  ['f45', 'F45', 'gym', ['f45']],
  ['snap-fitness', 'Snap Fitness', 'gym', ['snap fitness']],
  ['nytimes', 'The New York Times', 'news', ['nytimes', 'new york times', 'ny times']],
  ['wsj', 'The Wall Street Journal', 'news', ['wsj', 'wall street journal', 'dow jones']],
  ['washington-post', 'The Washington Post', 'news', ['washington post', 'washpost']],
  ['the-athletic', 'The Athletic', 'news', ['the athletic']],
  ['economist', 'The Economist', 'news', ['economist']],
  ['the-atlantic', 'The Atlantic', 'news', ['the atlantic']],
  ['medium', 'Medium', 'news', ['medium com']],
  ['substack', 'Substack', 'news', ['substack']],
  ['scribd', 'Everand', 'reading', ['scribd', 'everand']],
  ['walmart-plus', 'Walmart+', 'shopping', ['walmart plus', 'walmart']],
  ['costco', 'Costco', 'shopping', ['costco']],
  ['sams-club', "Sam's Club", 'shopping', ['sams club', 'sam s club']],
  ['dashpass', 'DashPass', 'delivery', ['dashpass', 'doordash']],
  ['uber-one', 'Uber One', 'delivery', ['uber one']],
  ['grubhub', 'Grubhub+', 'delivery', ['grubhub']],
  ['instacart', 'Instacart+', 'delivery', ['instacart']],
  ['hellofresh', 'HelloFresh', 'meals', ['hellofresh', 'hello fresh']],
  ['blue-apron', 'Blue Apron', 'meals', ['blue apron']],
  ['factor', 'Factor', 'meals', ['factor75', 'factor meals']],
  ['home-chef', 'Home Chef', 'meals', ['home chef']],
  ['everyplate', 'EveryPlate', 'meals', ['everyplate']],
  ['xbox', 'Xbox Game Pass', 'gaming', ['xbox', 'game pass']],
  ['playstation', 'PlayStation Plus', 'gaming', ['playstation', 'sony interactive']],
  ['nintendo', 'Nintendo Switch Online', 'gaming', ['nintendo']],
  ['nordvpn', 'NordVPN', 'security', ['nordvpn']],
  ['expressvpn', 'ExpressVPN', 'security', ['expressvpn']],
  ['surfshark', 'Surfshark', 'security', ['surfshark']],
  ['norton', 'Norton', 'security', ['norton', 'lifelock']],
  ['mcafee', 'McAfee', 'security', ['mcafee']],
];

const words = (text: string) => ` ${text.toLowerCase().replace(/\+/g, ' plus ').replace(/[^a-z0-9]+/g, ' ').trim()} `;

/** The known service a payee is, from any of the names it goes by; undefined when it is not on the list. */
export function knownServiceOf(names: (string | undefined)[]): KnownService | undefined {
  const text = words(names.filter(Boolean).join(' '));
  for (const [id, name, kind, phrases] of SERVICES) {
    if (phrases.some((phrase) => text.includes(` ${phrase} `))) return { id, name, kind, kindLabel: KINDS[kind]! };
  }
  return undefined;
}
