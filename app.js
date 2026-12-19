//Mark: Service Worker
const registerServiceWorker = async () => {
  if ("serviceWorker" in navigator) {
    try {
        const thisScript = document.currentScript;
        let buildTag = thisScript.getAttribute('data-buildTag');
        await navigator.serviceWorker.register("/sw.js?build-tag=" + buildTag, {
        scope: "/",
      });
    } catch (error) {
      console.error(`Service worker registration failed:`, error);
    }
  }
};
registerServiceWorker();

//Mark: YouTube Autoplay Based on Connection Speed
// COMMENTED OUT - Disabled to avoid interference with live audio streams
// function shouldAutoplayYouTube() {
//     // Check Network Information API
//     if (navigator.connection) {
//         const connection = navigator.connection;
//         const effectiveType = connection.effectiveType; // '4g', '3g', '2g', 'slow-2g'
//         const downlink = connection.downlink; // Bandwidth in Mbps
//         
//         // Autoplay if 4g connection or downlink > 1.5 Mbps
//         if (effectiveType === '4g' || (downlink && downlink > 1.5)) {
//             return true;
//         }
//     }
//     // Default to no autoplay for slower connections
//     return false;
// }

// function setupYouTubeAutoplay() {
//     const shouldAutoplay = shouldAutoplayYouTube();
//     
//     // Update home page YouTube embed
//     const homeEmbed = document.getElementById('home-youtube-embed');
//     if (homeEmbed) {
//         const currentSrc = homeEmbed.src;
//         // Remove autoplay first to get clean URL
//         let cleanSrc = currentSrc.replace(/[&?]autoplay=1/, '').replace(/autoplay=1[&?]/, '');
//         
//         if (shouldAutoplay) {
//             // Add autoplay parameter
//             const separator = cleanSrc.includes('?') ? '&' : '?';
//             homeEmbed.src = cleanSrc + separator + 'autoplay=1';
//         } else {
//             // Ensure autoplay is removed
//             homeEmbed.src = cleanSrc;
//         }
//     }
//     
//     // Update parceiros page YouTube embed
//     const parceirosEmbed = document.getElementById('parceiros-youtube-embed');
//     if (parceirosEmbed) {
//         const currentSrc = parceirosEmbed.src;
//         // Remove autoplay first to get clean URL
//         let cleanSrc = currentSrc.replace(/[&?]autoplay=1/, '').replace(/autoplay=1[&?]/, '');
//         
//         if (shouldAutoplay) {
//             // Add autoplay parameter
//             const separator = cleanSrc.includes('?') ? '&' : '?';
//             parceirosEmbed.src = cleanSrc + separator + 'autoplay=1';
//         } else {
//             // Ensure autoplay is removed
//             parceirosEmbed.src = cleanSrc;
//         }
//     }
// }

//Mark: SPA Navigation (Persistent Player)
function isInternalLink(url) {
    try {
        const link = new URL(url, window.location.origin);
        // Internal if same origin
        return link.origin === window.location.origin;
    } catch {
        return false;
    }
}

//Mark: Analytics
// Daily totals, plus a per-phone id for ad links (?c=ceu-azul, sertao-verde,
// amor-maior, forro-do-lima). Local/LAN posts to the dev server on :8098.
const EPISODE_MILESTONES = [
    [0.25, 'episodio_25'],
    [0.5, 'episodio_50'],
    [0.75, 'episodio_75'],
];
// Count listening in 1-minute ticks so short sessions still show on the dashboard.
const LIVE_HEARTBEAT_MS = 60 * 1000;
let currentEpisodeMeta = null;
const episodeMilestonesSent = {};
let liveHeartbeat = null;
let liveListening = false;
let liveStartedAt = 0;
let liveMinutesSent = 0;

function isLocalPreview() {
    const host = location.hostname;
    return host === 'localhost' || host === '127.0.0.1' || host.startsWith('192.168.');
}

function analyticsEndpoint(path = '/api/evento') {
    return isLocalPreview() ? 'http://127.0.0.1:8098' + path : path;
}

const CAMPAIGN_KEY = 'searaCampaign';
const VISITOR_KEY = 'searaVisitor';
const CAMPAIGN_MS = 7 * 24 * 60 * 60 * 1000;

function cookieValue(name) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = document.cookie.match(new RegExp('(?:^|; )' + escaped + '=([^;]*)'));
    return match ? decodeURIComponent(match[1]) : '';
}

function fallbackVisitorId() {
    const bytes = new Uint8Array(16);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(bytes);
    else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
}

function visitorId() {
    try {
        const existing = localStorage.getItem(VISITOR_KEY) || '';
        if (/^[0-9a-f-]{36}$/i.test(existing)) return existing;
        const id = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : fallbackVisitorId();
        localStorage.setItem(VISITOR_KEY, id);
        return id;
    } catch (error) {
        return '';
    }
}

function activeCampaign() {
    try {
        const saved = JSON.parse(localStorage.getItem(CAMPAIGN_KEY) || 'null');
        if (!saved || !/^[a-z0-9-]{1,40}$/.test(saved.code || '')) return null;
        if (Date.now() - saved.at > CAMPAIGN_MS) {
            localStorage.removeItem(CAMPAIGN_KEY);
            return null;
        }
        return saved;
    } catch (error) {
        return null;
    }
}

// The first ad link in a seven-day window is the one that gets the credit.
function rememberCampaign() {
    const code = (new URLSearchParams(location.search).get('c') || '').trim().toLowerCase();
    if (!/^[a-z0-9-]{1,40}$/.test(code)) return;
    if (activeCampaign()) return;
    try {
        localStorage.setItem(CAMPAIGN_KEY, JSON.stringify({
            code,
            at: Date.now(),
            fbclid: (new URLSearchParams(location.search).get('fbclid') || '').slice(0, 200),
            listened: false,
        }));
    } catch (error) {}
}

function postEvent(body) {
    // Automated browsers (crawlers, test tools) report navigator.webdriver.
    if (navigator.doNotTrack === '1' || navigator.webdriver) return;
    const payload = JSON.stringify(body);
    // text/plain avoids a CORS preflight, which sendBeacon cannot complete cross-origin
    // (needed for the local analytics server during development).
    const blob = new Blob([payload], { type: 'text/plain' });
    if (navigator.sendBeacon && navigator.sendBeacon(analyticsEndpoint(), blob)) return;
    fetch(analyticsEndpoint(), {
        method: 'POST',
        body: payload,
        headers: { 'Content-Type': 'text/plain' },
        keepalive: true,
        mode: 'cors',
    }).catch(() => {});
}

function track(name, props = {}) {
    postEvent({
        event: name,
        path: props.path || location.pathname,
        program: props.program || '',
        episode: props.episode || '',
        station: props.station || '',
        hour: props.hour ?? '',
        device: window.matchMedia('(max-width: 768px)').matches ? 'mobile' : 'desktop',
    });
}

function postCampaign(name, extra = {}) {
    const campaign = activeCampaign();
    const id = visitorId();
    if (!campaign || !id) return;
    const eventId = `${name}.${campaign.code}.${campaign.at}`;
    postEvent({
        event: name,
        path: location.pathname,
        program: extra.program || '',
        episode: '',
        station: '',
        hour: '',
        device: window.matchMedia('(max-width: 768px)').matches ? 'mobile' : 'desktop',
        campaign: campaign.code,
        visitor: id,
        fbclid: campaign.fbclid || '',
        fbp: cookieValue('_fbp'),
        fbc: cookieValue('_fbc'),
        eventId,
    });
    if (name === 'ouviu' && typeof fbq === 'function') {
        fbq('trackCustom', 'Listened', {
            campaign: campaign.code,
            program: extra.program || '',
        }, { eventID: eventId });
    }
}

function trackCampaignArrival() {
    if (!activeCampaign()) return;
    postCampaign('chegada', { program: currentLiveProgramTitle() });
}

function noteCampaignListen() {
    const campaign = activeCampaign();
    if (!campaign || campaign.listened) return;
    campaign.listened = true;
    try {
        localStorage.setItem(CAMPAIGN_KEY, JSON.stringify(campaign));
    } catch (error) {}
    postCampaign('ouviu', { program: currentLiveProgramTitle() || 'Ao Vivo' });
}

function episodePathFor(url) {
    const card = [...document.querySelectorAll('[data-audio-url]')].find(el => el.dataset.audioUrl === url);
    return card?.dataset.path || '';
}

function trackEpisodeMilestones(url, position, duration) {
    if (!url || duration <= 0) return;
    const sent = episodeMilestonesSent[url] || (episodeMilestonesSent[url] = new Set());
    const meta = (currentEpisodeMeta && currentEpisodeMeta.url === url)
        ? currentEpisodeMeta
        : { program: '', episode: '', path: episodePathFor(url) };
    const ratio = position / duration;
    for (const [mark, name] of EPISODE_MILESTONES) {
        if (ratio >= mark && !sent.has(name)) {
            sent.add(name);
            track(name, meta);
        }
    }
    if (position >= duration - FINISHED_MARGIN_SECONDS && !sent.has('episodio_fim')) {
        sent.add('episodio_fim');
        track('episodio_fim', meta);
    }
}

function currentStationId() {
    return localStorage.getItem('preferredStreamId') || '102';
}

function currentLiveProgramTitle() {
    // Same rules as the Programação page / live banner: named slot when on air,
    // otherwise the schedule fallback ("Ao Vivo" for open segments).
    const schedule = getLiveSchedule();
    if (!schedule) return '';
    const time = stationTime(new Date());
    const index = findProgramIndex(schedule.programs, time);
    if (index >= 0) return schedule.programs[index].title || '';
    return schedule.fallback?.title || 'Ao Vivo';
}

function liveTrackProps() {
    const time = stationTime(new Date());
    return {
        station: currentStationId(),
        program: currentLiveProgramTitle(),
        hour: String(Math.floor(time.minutes / 60)).padStart(2, '0'),
    };
}

function flushLiveMinutes() {
    if (!liveListening || !liveStartedAt) return;
    const elapsed = Date.now() - liveStartedAt;
    let minutes = Math.floor(elapsed / LIVE_HEARTBEAT_MS);
    // Short sessions still count: after 30s with no full minute yet, credit one.
    if (minutes === 0 && elapsed >= 30 * 1000) minutes = 1;
    if (elapsed >= LIVE_HEARTBEAT_MS) noteCampaignListen();
    while (liveMinutesSent < minutes) {
        liveMinutesSent += 1;
        track('ao_vivo_5min', liveTrackProps());
    }
}

function stopLiveAnalytics(sendEnd = true) {
    if (liveHeartbeat) {
        clearInterval(liveHeartbeat);
        liveHeartbeat = null;
    }
    if (liveListening) {
        flushLiveMinutes();
        if (sendEnd) track('ao_vivo_fim', liveTrackProps());
    }
    liveListening = false;
    liveStartedAt = 0;
    liveMinutesSent = 0;
}

function startLiveAnalytics() {
    if (streamFullTime > 0) return;
    stopLiveAnalytics(false);
    liveListening = true;
    liveStartedAt = Date.now();
    liveMinutesSent = 0;
    track('ao_vivo_inicio', liveTrackProps());
    liveHeartbeat = setInterval(() => {
        if (stream.paused || streamFullTime > 0) {
            stopLiveAnalytics();
            return;
        }
        flushLiveMinutes();
    }, 15 * 1000);
}

function trackEpisodeAction(name, cardOrMeta) {
    if (!cardOrMeta) {
        track(name);
        return;
    }
    if (cardOrMeta.dataset) {
        track(name, {
            path: cardOrMeta.dataset.path || '',
            program: cardOrMeta.dataset.program || '',
            episode: cardOrMeta.dataset.title || '',
        });
        return;
    }
    track(name, cardOrMeta);
}

async function navigateToPage(url, addToHistory = true) {
    try {
        document.body.classList.add('navigating');
        
        const response = await fetch(url);
        if (!response.ok) throw new Error('Page not found');
        
        const html = await response.text();
        const parser = new DOMParser();
        const newDoc = parser.parseFromString(html, 'text/html');
        
        const newContent = newDoc.getElementById('page-content');
        if (!newContent) throw new Error('No page-content found');
        
        const currentContent = document.getElementById('page-content');
        currentContent.innerHTML = newContent.innerHTML;
        currentContent.setAttribute('data-page-type', newContent.getAttribute('data-page-type') || '');
        
        document.title = newDoc.title;
        document.body.className = newDoc.body.className;
        
        if (addToHistory) {
            history.pushState({ url: url }, '', url);
        }
        
        window.scrollTo(0, 0);
        document.body.classList.remove('navigating');
        initializePage();
        
    } catch (error) {
        window.location.href = url;
    }
}

// Intercept all internal link clicks
document.addEventListener('DOMContentLoaded', () => {
    document.addEventListener('click', (e) => {
        const link = e.target.closest('a');
        
        if (link && link.href && isInternalLink(link.href) && !link.target && !link.download) {
            e.preventDefault();
            navigateToPage(link.href);
        }
    });
    initializePage();
    trackCampaignArrival();
});

// Handle browser back/forward buttons
window.addEventListener('popstate', (e) => {
    if (e.state && e.state.url) {
        navigateToPage(e.state.url, false);
    } else {
        navigateToPage(window.location.pathname, false);
    }
    updateBackButtonVisibility();
});

// Keep ?c= and fbclid on the first page so the pixel can read the click.
rememberCampaign();
const arrivedAt = window.location.pathname + window.location.search;
history.replaceState({ url: arrivedAt }, '', arrivedAt);
updateBackButtonVisibility();

const STREAM_CONFIG = {
    '102': {
        url: 'https://radioseara.fm/stream102', //'https://radioseara.fm/stream102'
        name: 'Nova Russas 102,7',
        coords: { lat: -4.707070, lon: -40.563689 }
    },
    '104': {
        url: 'https://radioseara.fm/stream104', //'https://radioseara.fm/stream104'
        name: 'Ibiapina 104,7',
        coords: { lat: -3.944082, lon: -40.849463 }
    }
};

const LIVE_STREAM_ARTWORK = 'https://radioseara.fm/recursos/capas/semmarca/ao-vivo.webp';
const LIVE_RECONNECT_MAX = 8;
let liveReconnectTimer = null;
let liveReconnecting = false;
let liveReconnectAttempts = 0;

// Loading indicator management (only for bar player)
function showLoadingIndicator() {
    const barButton = document.getElementById('bar-play-button');
    if (barButton) barButton.classList.add('buffering');
}

function hideLoadingIndicator() {
    const barButton = document.getElementById('bar-play-button');
    if (barButton) barButton.classList.remove('buffering');
}

function isLiveAudio() {
    return streamFullTime === 0;
}

function livePlayIntended() {
    const playBtn = document.getElementById('bar-play-button');
    return !!(playBtn && playBtn.classList.contains('playing'));
}

function reloadLiveSource() {
    const sourceEl = stream.getElementsByTagName('source')[0];
    if (!sourceEl) return;
    const base = STREAM_CONFIG[currentStationId()].url;
    // Cache-bust so the browser opens a fresh Icecast HTTP connection.
    sourceEl.setAttribute('src', base + (base.includes('?') ? '&' : '?') + '_=' + Date.now());
    streamFullTime = 0;
    stream.load();
}

function scheduleLiveReconnect() {
    if (!isLiveAudio() || !livePlayIntended()) return;
    if (liveReconnecting) return;
    if (liveReconnectAttempts >= LIVE_RECONNECT_MAX) {
        removeClass('bar-play-button', 'playing');
        hideLoadingIndicator();
        stopLiveAnalytics();
        liveReconnectAttempts = 0;
        return;
    }
    liveReconnecting = true;
    showLoadingIndicator();
    const delay = Math.min(1000 * Math.pow(1.5, liveReconnectAttempts), 10000);
    liveReconnectAttempts += 1;
    clearTimeout(liveReconnectTimer);
    liveReconnectTimer = setTimeout(() => {
        reloadLiveSource();
        stream.play().then(() => {
            liveReconnecting = false;
            hideLoadingIndicator();
            startLiveAnalytics();
        }).catch(() => {
            liveReconnecting = false;
            scheduleLiveReconnect();
        });
    }, delay);
}

function resetLiveReconnect() {
    liveReconnectAttempts = 0;
    liveReconnecting = false;
    clearTimeout(liveReconnectTimer);
    liveReconnectTimer = null;
}

// Calculate distance between two coordinates using Haversine formula
function calculateDistance(lat1, lon1, lat2, lon2) {
    const R = 6371; // Earth's radius in kilometers
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
              Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
              Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

// Get user location via IP and determine closest stream
async function determineClosestStream() {
    // Check localStorage first
    const savedStreamId = localStorage.getItem('preferredStreamId');
    if (savedStreamId && (savedStreamId === '102' || savedStreamId === '104')) {
        return savedStreamId;
    }

    try {
        // Use ipapi.co for IP-based geolocation (free tier, no API key needed)
        const response = await fetch('https://ipapi.co/json/');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        
        if (data.latitude && data.longitude) {
            const userLat = data.latitude;
            const userLon = data.longitude;
            
            // Calculate distances to both cities
            const dist102 = calculateDistance(
                userLat, userLon,
                STREAM_CONFIG['102'].coords.lat,
                STREAM_CONFIG['102'].coords.lon
            );
            const dist104 = calculateDistance(
                userLat, userLon,
                STREAM_CONFIG['104'].coords.lat,
                STREAM_CONFIG['104'].coords.lon
            );
            
            // Return closest stream
            const closestStreamId = dist102 < dist104 ? '102' : '104';
            localStorage.setItem('preferredStreamId', closestStreamId);
            return closestStreamId;
        }
    } catch (error) {
        console.warn('Geolocation failed, defaulting to stream 102:', error);
    }
    
    // Default to stream102 if geolocation fails
    return '102';
}

function initializePage(){
    localizeSchedule();
    updateLiveSchedule();
    renderMyList();
    renderListenProgress();
    updateBackButtonVisibility();
    track('pagina', { path: location.pathname });
    // setupYouTubeAutoplay(); // COMMENTED OUT - Disabled to avoid interference with live audio streams
}

// Show/hide back button based on current URL
function updateBackButtonVisibility() {
    const backButton = document.getElementById('back-button');
    if (!backButton) return;
    
    const currentPath = window.location.pathname;
    // Show back button if not on home page
    if (currentPath === '/' || currentPath === '') {
        addClass('back-button', 'hidden');
    } else {
        removeClass('back-button', 'hidden');
    }
}

//Mark: Live Schedule
// The schedule is defined in LiveSchedule.swift and embedded in the page as JSON.
function getLiveSchedule(){
    const dataEl = document.getElementById('live-schedule');
    if(!dataEl){
        return null;
    }
    try {
        return JSON.parse(dataEl.textContent);
    } catch (error) {
        console.error('Invalid live schedule data:', error);
        return null;
    }
}

// Program times are station time, so use Nova Russas' clock rather than the listener's.
const STATION_TIME_FORMAT = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Fortaleza',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
});
const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const WEEKDAY_NAMES = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

function stationTime(date){
    const parts = {};
    STATION_TIME_FORMAT.formatToParts(date).forEach(part => {
        parts[part.type] = part.value;
    });
    return {
        day: WEEKDAY_INDEX[parts.weekday],
        minutes: (Number(parts.hour) % 24) * 60 + Number(parts.minute)
    };
}

function timeToMinutes(time){
    const [hours, minutes] = time.split(':').map(Number);
    return hours * 60 + minutes;
}

function isAiring(program, time){
    if(!program.days.includes(time.day)){
        return false;
    }
    const start = timeToMinutes(program.start);
    const end = timeToMinutes(program.end);
    if(end < start){
        // Overnight program (e.g., 22:00 - 02:00)
        return time.minutes >= start || time.minutes < end;
    }
    return time.minutes >= start && time.minutes < end;
}

function programLength(program){
    const length = timeToMinutes(program.end) - timeToMinutes(program.start);
    return length > 0 ? length : length + 24 * 60;
}

// Indexes of every program on the air; more than one when a program airs inside a longer one.
function findAiringIndexes(programs, time){
    return programs.map((program, index) => index).filter(index => isAiring(programs[index], time));
}

// Returns the index of the program on the air, or -1 when none is. A program airing inside a longer one wins.
function findProgramIndex(programs, time){
    return findAiringIndexes(programs, time).reduce((best, index) =>
        best === -1 || programLength(programs[index]) < programLength(programs[best]) ? index : best, -1);
}

// The next `count` program starts within the coming week, soonest first.
function findUpcomingPrograms(programs, time, count){
    const upcoming = [];
    programs.forEach(program => {
        const start = timeToMinutes(program.start);
        for(let dayOffset = 0; dayOffset <= 7; dayOffset++){
            if(!program.days.includes((time.day + dayOffset) % 7)){
                continue;
            }
            const minutesUntil = dayOffset * 24 * 60 + start - time.minutes;
            if(minutesUntil > 0){
                upcoming.push({ program, minutesUntil, dayOffset });
            }
        }
    });
    return upcoming.sort((a, b) => a.minutesUntil - b.minutesUntil).slice(0, count);
}

const MINUTES_PER_DAY = 24 * 60;
const MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY;

function formatMinutes(minutes){
    const time = (minutes % MINUTES_PER_DAY + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    return String(Math.floor(time / 60)).padStart(2, '0') + ':' + String(time % 60).padStart(2, '0');
}

// How many minutes the listener's clock is ahead of the station's; negative when behind (-180 in Kansas in winter).
function listenerOffset(now){
    const station = stationTime(now);
    let offset = (now.getDay() * MINUTES_PER_DAY + now.getHours() * 60 + now.getMinutes()) -
                 (station.day * MINUTES_PER_DAY + station.minutes);
    if(offset > MINUTES_PER_WEEK / 2) offset -= MINUTES_PER_WEEK;
    if(offset < -MINUTES_PER_WEEK / 2) offset += MINUTES_PER_WEEK;
    return offset;
}

// When an upcoming program starts, on the listener's clock.
function localStart(entry, now){
    const start = new Date(now);
    start.setSeconds(0, 0);
    start.setTime(start.getTime() + entry.minutesUntil * 60 * 1000);
    return start;
}

function dayLabel(start, now){
    const days = Math.round((new Date(start).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / (24 * 60 * 60 * 1000));
    // A program starting at midnight tonight reads better as "às 00:00" than "amanhã às 00:00".
    if(days === 0 || (days === 1 && start.getHours() === 0 && start.getMinutes() === 0)){
        return '';
    }
    if(days === 1){
        return 'amanhã';
    }
    return WEEKDAY_NAMES[start.getDay()];
}

function describeNextProgram(next, now){
    const start = localStart(next, now);
    const day = dayLabel(start, now);
    return next.program.title + ' ' + (day ? day + ' ' : '') + 'às ' + formatMinutes(start.getHours() * 60 + start.getMinutes());
}

function renderUpcomingList(listEl, upcoming, now){
    listEl.replaceChildren(...upcoming.map(entry => {
        const item = document.createElement('li');
        const timeEl = document.createElement('span');
        const titleEl = document.createElement('span');
        const start = localStart(entry, now);
        const day = dayLabel(start, now);
        timeEl.className = 'time';
        timeEl.textContent = (day ? day + ' ' : '') + formatMinutes(start.getHours() * 60 + start.getMinutes());
        titleEl.className = 'program-title';
        titleEl.textContent = entry.program.title;
        item.append(timeEl, titleEl);
        return item;
    }));
}

function updateLiveSchedule(now = new Date()){
    const schedule = getLiveSchedule();
    if(!schedule){
        return;
    }
    const time = stationTime(now);
    const currentIndex = findProgramIndex(schedule.programs, time);
    updateLiveBanner(schedule, currentIndex, time, now);
    highlightCurrentProgram(currentIndex, findAiringIndexes(schedule.programs, time), time, now);
}

function updateLiveBanner(schedule, currentIndex, time, now){
    const titleEl = document.getElementById('live-program-title');
    const descriptionEl = document.getElementById('live-program-description');
    if(!titleEl || !descriptionEl){
        return;
    }

    const program = currentIndex === -1 ? schedule.fallback : schedule.programs[currentIndex];
    titleEl.textContent = program.title;
    descriptionEl.textContent = program.description;

    const upcoming = findUpcomingPrograms(schedule.programs, time, 3);
    const listEl = document.getElementById('live-upcoming-list');
    if(listEl){
        renderUpcomingList(listEl, upcoming, now);
    }

    const nextEl = document.getElementById('live-program-next');
    if(nextEl){
        nextEl.textContent = upcoming.length ? describeNextProgram(upcoming[0], now) : 'Ver programação completa';
    }
}

// Day sections follow the listener's calendar; each program card keeps its station day in data-day.
function highlightCurrentProgram(currentIndex, airingIndexes, time, now){
    document.querySelectorAll('.schedule-day').forEach(dayEl => {
        dayEl.classList.toggle('today', Number(dayEl.dataset.day) === now.getDay());
    });
    document.querySelectorAll('.schedule-program').forEach(programEl => {
        const today = Number(programEl.dataset.day) === time.day;
        const index = Number(programEl.dataset.programIndex);
        programEl.classList.toggle('on-air', today && index === currentIndex);
        programEl.classList.toggle('airing', today && index !== currentIndex && airingIndexes.includes(index));
    });
}

// Keep the banner and highlight current as programs start and end.
setInterval(() => updateLiveSchedule(), 60 * 1000);

// The page is built in station time. When the listener's clock differs, redraw the grid in their own times and days.
function localizeSchedule(now = new Date()){
    const schedule = getLiveSchedule();
    const sections = document.querySelectorAll('.schedule-day');
    const offset = schedule && sections.length ? listenerOffset(now) : 0;
    if(offset === 0){
        return;
    }

    const byDay = [[], [], [], [], [], [], []];
    schedule.programs.forEach((program, index) => {
        program.days.forEach(stationDay => {
            const start = ((stationDay * MINUTES_PER_DAY + timeToMinutes(program.start) + offset) % MINUTES_PER_WEEK + MINUTES_PER_WEEK) % MINUTES_PER_WEEK;
            byDay[Math.floor(start / MINUTES_PER_DAY)].push({
                program, index, stationDay, start: start % MINUTES_PER_DAY, length: programLength(program)
            });
        });
    });

    // Same rule as LiveSchedule.isNested: a shorter program that airs entirely within a longer one.
    const isNested = (inner, outer) =>
        outer.start <= inner.start && inner.start + inner.length <= outer.start + outer.length && inner.length < outer.length;
    sections.forEach(section => {
        const entries = byDay[Number(section.dataset.day)].sort((a, b) => a.start - b.start);
        const top = entries.filter(entry => !entries.some(other => isNested(entry, other)));
        section.querySelector('.schedule-list').replaceChildren(...top.map(entry =>
            scheduleCard(entry, entries.filter(other => isNested(other, entry)))));
        section.classList.toggle('hidden', top.length === 0);
    });

    const description = document.querySelector('.banner .description');
    const stationNote = 'Horários de Nova Russas, CE.';
    if(description && description.textContent.includes(stationNote)){
        const hours = Math.abs(offset) / 60;
        const amount = String(hours).replace('.', ',') + (hours === 1 ? ' hora' : ' horas');
        description.textContent = description.textContent.replace(stationNote,
            'Horários no seu fuso horário. Em Nova Russas, CE, são ' + amount + (offset < 0 ? ' a mais.' : ' a menos.'));
    }
}

// Matches the markup of scheduleProgram in Theme+Seara.swift.
function scheduleCard(entry, nested = []){
    const item = document.createElement('li');
    item.className = nested.length ? 'schedule-program has-nested' : 'schedule-program';
    item.dataset.day = entry.stationDay;
    item.dataset.programIndex = entry.index;

    const timeEl = document.createElement('p');
    timeEl.className = 'schedule-time';
    timeEl.textContent = formatMinutes(entry.start) + ' – ' + formatMinutes(entry.start + entry.length);
    const info = document.createElement('div');
    info.className = 'schedule-info';
    const title = document.createElement('h3');
    title.textContent = entry.program.title;
    info.append(title);
    if(entry.program.description){
        const description = document.createElement('p');
        description.className = 'description';
        description.textContent = entry.program.description;
        info.append(description);
    }
    item.append(timeEl, info);

    if(nested.length){
        const list = document.createElement('ul');
        list.className = 'schedule-nested';
        list.append(...nested.map(inner => scheduleCard(inner)));
        item.append(list);
    }
    return item;
}

//Mark: Player Controls

var stream = document.getElementById("player");
var streamFullTime = 0 //in seconds
var streamTitle = '';
var scrubUpdater
stream.volume = 0.5;

stream.addEventListener("loadstart", function() {
    if (!stream.paused) {
        showLoadingIndicator();
    }
});
stream.addEventListener("canplay", function() {
    hideLoadingIndicator();
});
stream.addEventListener('playing', function() {
    if (isLiveAudio()) resetLiveReconnect();
    hideLoadingIndicator();
});
stream.addEventListener('error', function() {
    if (isLiveAudio() && livePlayIntended()) scheduleLiveReconnect();
});
stream.addEventListener('stalled', function() {
    if (!isLiveAudio() || !livePlayIntended() || liveReconnecting) return;
    clearTimeout(liveReconnectTimer);
    liveReconnectTimer = setTimeout(() => {
        if (isLiveAudio() && livePlayIntended() && stream.readyState < 2) {
            scheduleLiveReconnect();
        }
    }, 8000);
});

stream.addEventListener("volumechange", function() {
    // Show volume slider only on non-iOS devices
    // iOS typically doesn't allow programmatic volume control
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
    if (!isIOS) {
    removeClass("volume", "hidden");
    }
});


//Mark: Media Session API
if('mediaSession' in navigator) {
  const player = document.getElementById('player');
  
  // Initialize with default live stream metadata
  navigator.mediaSession.metadata = new MediaMetadata({
    title: 'Rádio Seara',
    artist: 'Ao Vivo',
    artwork: [
      {
        src: 'https://radioseara.fm/recursos/capas/semmarca/ao-vivo.webp',
        sizes: '256x256',
        type: 'image/webp'
      },
      {
        src: 'https://radioseara.fm/recursos/capas/semmarca/ao-vivo.webp',
        sizes: '512x512',
        type: 'image/webp'
      }
    ]
  });
  
  // Action handlers for play/pause from lock screen and notifications
  navigator.mediaSession.setActionHandler('play', () => {
    if (player.paused) {
        playStream();
      }
  });
  
  navigator.mediaSession.setActionHandler('pause', () => {
    if (!player.paused) {
        pauseStream();
      }
  });
}    

// Lock-screen and headset seeking, only while an episode is loaded.
const EPISODE_SEEK_ACTIONS = {
    seekbackward: details => skipBy(-(details.seekOffset || 15)),
    seekforward: details => skipBy(details.seekOffset || 30),
    seekto: details => seekTo(details.seekTime)
};

function setEpisodeSeekHandlers(enabled){
    if (!('mediaSession' in navigator)) return;
    Object.entries(EPISODE_SEEK_ACTIONS).forEach(([action, handler]) => {
        try {
            navigator.mediaSession.setActionHandler(action, enabled ? handler : null);
        } catch (error) {} // Older browsers reject actions they don't know.
    });
    if (!enabled && navigator.mediaSession.setPositionState) {
        try {
            navigator.mediaSession.setPositionState();
        } catch (error) {}
    }
}

function updatePositionState(){
    if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState || !currentEpisodeUrl) return;
    const duration = episodeDuration();
    if (!(duration > 0)) return;
    try {
        navigator.mediaSession.setPositionState({
            duration: duration,
            playbackRate: stream.playbackRate,
            position: Math.min(stream.currentTime, duration)
        });
    } catch (error) {}
}
['seeked', 'ratechange', 'play', 'pause'].forEach(type => stream.addEventListener(type, updatePositionState));

//Mark: Skip and Speed
const PLAYBACK_RATES = [1, 1.25, 1.5, 2];

function episodeDuration(){
    return Number.isFinite(stream.duration) && stream.duration > 0 ? stream.duration : streamFullTime;
}

function skipBy(seconds){
    seekTo(stream.currentTime + seconds);
}

function seekTo(seconds){
    if (!(streamFullTime > 0)) return;
    stream.currentTime = Math.min(Math.max(seconds, 0), episodeDuration());
    updateScrubber();
    saveCurrentProgress();
}

function savedPlaybackRate(){
    const rate = Number(localStorage.getItem('playbackRate'));
    return PLAYBACK_RATES.includes(rate) ? rate : 1;
}

function applyPlaybackRate(rate){
    stream.defaultPlaybackRate = rate;
    stream.playbackRate = rate;
    const button = document.getElementById('speed-toggle');
    if (button) {
        button.textContent = String(rate).replace('.', ',') + '×';
    }
}

function cycleSpeed(){
    const next = PLAYBACK_RATES[(PLAYBACK_RATES.indexOf(stream.playbackRate) + 1) % PLAYBACK_RATES.length];
    localStorage.setItem('playbackRate', next);
    applyPlaybackRate(next);
}

//Mark: Listening Progress
// Each episode's position is kept on the listener's device, keyed by audio URL.
const PROGRESS_KEY = 'listenProgress';
const PROGRESS_MAX_ENTRIES = 50;
const PROGRESS_SAVE_INTERVAL = 5000;
const RESUME_MIN_SECONDS = 15;
const RESUME_REWIND_SECONDS = 20; // Replay a little so listeners can pick the thread back up.
const FINISHED_MARGIN_SECONDS = 30;

// Set only after the saved position is restored, so a fresh load can't overwrite it with 0.
let currentEpisodeUrl = null;
let pendingEpisodeUrl = null;
let lastProgressSave = 0;

function loadProgress(){
    try {
        return JSON.parse(localStorage.getItem(PROGRESS_KEY)) || {};
    } catch (error) {
        return {};
    }
}

function saveProgress(url, position, duration){
    const progress = loadProgress();
    const previous = progress[url];
    progress[url] = {
        t: Math.floor(position),
        d: Math.round(duration),
        done: position >= duration - FINISHED_MARGIN_SECONDS || Boolean(previous && previous.done),
        updated: Date.now()
    };
    Object.keys(progress)
        .sort((a, b) => progress[b].updated - progress[a].updated)
        .slice(PROGRESS_MAX_ENTRIES)
        .forEach(oldUrl => delete progress[oldUrl]);
    try {
        localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress));
    } catch (error) {} // Storage full or disabled (private browsing).
    trackEpisodeMilestones(url, position, duration);
    renderListenProgress(url);
}

function saveCurrentProgress(){
    lastProgressSave = Date.now();
    const duration = episodeDuration();
    if (currentEpisodeUrl && duration > 0) {
        saveProgress(currentEpisodeUrl, stream.currentTime, duration);
    }
}

function isUnfinished(entry){
    return entry.t >= RESUME_MIN_SECONDS && entry.t < entry.d - FINISHED_MARGIN_SECONDS;
}

// A play counts once this much audio has actually played, so quick taps don't add plays.
const PLAY_COUNT_SECONDS = 10;
let pendingPlay = null;

stream.addEventListener('timeupdate', () => {
    if (!pendingPlay || stream.paused || isLiveAudio()) return;
    const now = stream.currentTime;
    // Small forward steps are playback; bigger jumps are seeks and don't count.
    const step = pendingPlay.last === null ? 0 : now - pendingPlay.last;
    if (step > 0 && step < 2) pendingPlay.listened += step;
    pendingPlay.last = now;
    if (pendingPlay.listened >= PLAY_COUNT_SECONDS) {
        track('episodio_play', pendingPlay.meta);
        noteCampaignListen();
        pendingPlay = null;
    }
});

stream.addEventListener('loadedmetadata', () => {
    if (!pendingEpisodeUrl) return;
    const entry = loadProgress()[pendingEpisodeUrl];
    if (entry && isUnfinished(entry)) {
        stream.currentTime = Math.max(entry.t - RESUME_REWIND_SECONDS, 0);
    }
    currentEpisodeUrl = pendingEpisodeUrl;
    pendingEpisodeUrl = null;
    updateScrubber();
    updatePositionState();
});
stream.addEventListener('pause', saveCurrentProgress);
stream.addEventListener('ended', () => {
    saveCurrentProgress();
    if (isLiveAudio()) {
        // Icecast closed the HTTP response; reopen instead of treating it like an episode end.
        addClass('bar-play-button', 'playing');
        scheduleLiveReconnect();
        return;
    }
    removeClass("bar-play-button", "playing");
    clearInterval(scrubUpdater);
    playNextInMyList(currentEpisodeUrl);
});
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
        saveCurrentProgress();
    }
});

function renderListenProgress(onlyUrl){
    const progress = loadProgress();
    document.querySelectorAll('[data-audio-url]').forEach(item => {
        const url = item.dataset.audioUrl;
        const info = item.querySelector('.info');
        if ((onlyUrl && url !== onlyUrl) || !info) return;

        const entry = progress[url];
        const unfinished = entry && isUnfinished(entry);
        let el = info.querySelector('.listen-progress');
        if (!entry || !(unfinished || entry.done)) {
            if (el) el.remove();
            return;
        }
        if (!el) {
            el = document.createElement('div');
            el.className = 'listen-progress';
            el.innerHTML = '<span class="track"><span class="fill"></span></span><span class="label"></span>';
            const anchor = info.querySelector('.date-time') || info.querySelector('h3');
            anchor ? anchor.after(el) : info.prepend(el);
        }
        el.classList.toggle('finished', !unfinished);
        el.querySelector('.fill').style.width = (unfinished ? entry.t / entry.d * 100 : 100) + '%';
        el.querySelector('.label').textContent = unfinished ? 'Continuar de ' + formatTime(entry.t) : 'Ouvido ✓';
    });
}

//Mark: Minha Lista
// The listener's own queue of episodes, kept on this device. When one ends, it leaves the list and the next one plays.
const MY_LIST_KEY = 'myList';

function getMyList(){
    try {
        const list = JSON.parse(localStorage.getItem(MY_LIST_KEY));
        return Array.isArray(list) ? list : [];
    } catch (error) {
        return [];
    }
}

function saveMyList(list){
    try {
        localStorage.setItem(MY_LIST_KEY, JSON.stringify(list));
    } catch (error) {}
    renderMyList();
}

function myListIndex(url, list = getMyList()){
    return url ? list.findIndex(entry => entry.url === url) : -1;
}

function episodeFromCard(card){
    return {
        url: card.dataset.audioUrl,
        title: card.dataset.title,
        program: card.dataset.program,
        image: card.dataset.image,
        path: card.dataset.path,
        duration: Number(card.dataset.duration) || 0
    };
}

function toggleMyList(button){
    const card = button.closest('[data-audio-url]');
    if (!card) return;
    const list = getMyList();
    const index = myListIndex(card.dataset.audioUrl, list);
    if (index === -1) {
        list.push(episodeFromCard(card));
        trackEpisodeAction('lista', card);
    } else {
        list.splice(index, 1);
    }
    saveMyList(list);
}

function playingListIndex(list){
    return myListIndex(currentEpisodeUrl || pendingEpisodeUrl, list);
}

// The playing episode keeps its place, so nothing can be moved onto or past it.
function canMoveInMyList(index, offset, list){
    const to = index + offset;
    const playing = playingListIndex(list);
    return to >= 0 && to < list.length && index !== playing && to !== playing;
}

function moveInMyList(url, offset){
    const list = getMyList();
    const from = myListIndex(url, list);
    const to = from + offset;
    if (from === -1 || !canMoveInMyList(from, offset, list)) return;
    list.splice(to, 0, list.splice(from, 1)[0]);
    saveMyList(list);
}

function removeFromMyList(url){
    saveMyList(getMyList().filter(entry => entry.url !== url));
}

function playListEntry(entry){
    playEpisode(entry.url, entry.title, entry.duration, entry.program, entry.image);
}

function playMyList(){
    const list = getMyList();
    if (list.length) {
        playListEntry(list[0]);
    }
}

// After a list episode, the one below it plays next; after any other episode, the top of the list does.
function nextInMyList(url, list = getMyList()){
    const index = myListIndex(url, list);
    return list[index + 1] || null;
}

function playNextInMyList(finishedUrl){
    const list = getMyList();
    const next = nextInMyList(finishedUrl, list);
    const index = myListIndex(finishedUrl, list);
    if (index !== -1) {
        list.splice(index, 1);
        saveMyList(list);
    }
    if (next) {
        playListEntry(next);
    }
}

function skipInMyList(offset){
    const list = getMyList();
    const url = currentEpisodeUrl || pendingEpisodeUrl;
    const index = myListIndex(url, list);
    const target = offset > 0 ? nextInMyList(url, list) : (index > 0 ? list[index - 1] : null);
    if (target) {
        playListEntry(target);
    }
}

// "A seguir" in the player, plus next/previous on the lock screen, while an episode plays.
function updateMyListPlayer(){
    const list = getMyList();
    const url = currentEpisodeUrl || pendingEpisodeUrl;
    const index = myListIndex(url, list);
    const next = url ? nextInMyList(url, list) : null;
    const nextEl = document.getElementById('bar-player-next');
    if (nextEl) {
        nextEl.textContent = next ? 'A seguir: ' + next.title : '';
        nextEl.classList.toggle('hidden', !next);
    }
    if ('mediaSession' in navigator) {
        const setHandler = (action, handler) => {
            try {
                navigator.mediaSession.setActionHandler(action, handler);
            } catch (error) {}
        };
        setHandler('nexttrack', next ? () => skipInMyList(1) : null);
        setHandler('previoustrack', index > 0 ? () => skipInMyList(-1) : null);
    }
}

function renderMyList(){
    const list = getMyList();
    const urls = new Set(list.map(entry => entry.url));
    document.querySelectorAll('.add-to-list').forEach(button => {
        const card = button.closest('[data-audio-url]');
        const inList = Boolean(card && urls.has(card.dataset.audioUrl));
        button.classList.toggle('in-list', inList);
        button.textContent = inList ? '✓ Na lista' : '+ Minha lista';
    });
    const count = document.getElementById('my-list-count');
    if (count) {
        count.textContent = list.length;
        count.classList.toggle('hidden', list.length === 0);
    }
    renderMyListPage(list);
    updateMyListPlayer();
}

function renderMyListPage(list){
    const listEl = document.getElementById('my-list');
    if (!listEl) return;
    listEl.replaceChildren(...list.map((entry, index) => myListCard(entry, index, list)));
    removeClass('my-list-empty', 'hidden');
    removeClass('my-list-play', 'hidden');
    addClass(list.length ? 'my-list-empty' : 'my-list-play', 'hidden');
    renderListenProgress();
}

function myListCard(entry, index, list){
    const playing = index === playingListIndex(list);
    const item = document.createElement('li');
    item.dataset.audioUrl = entry.url;
    item.classList.toggle('now-playing', playing);
    item.innerHTML =
        '<article>' +
            '<button class="play" aria-label="Tocar"></button>' +
            '<div class="info"><h3><a></a></h3><p class="date-time"></p></div>' +
            '<div class="episode-actions my-list-actions">' +
                '<button class="move" aria-label="Mover para cima">↑</button>' +
                '<button class="move" aria-label="Mover para baixo">↓</button>' +
                '<button class="remove">Remover</button>' +
            '</div>' +
        '</article>';
    const link = item.querySelector('h3 a');
    link.href = entry.path;
    link.textContent = entry.title;
    item.querySelector('.date-time').textContent =
        (playing ? 'Tocando agora · ' : '') +
        entry.program + (entry.duration ? ' | ' + Math.ceil(entry.duration / 60) + ' min' : '');
    item.querySelector('.play').onclick = () => playListEntry(entry);
    const [up, down] = item.querySelectorAll('.move');
    up.disabled = !canMoveInMyList(index, -1, list);
    down.disabled = !canMoveInMyList(index, 1, list);
    up.onclick = () => moveInMyList(entry.url, -1);
    down.onclick = () => moveInMyList(entry.url, 1);
    item.querySelector('.remove').onclick = () => removeFromMyList(entry.url);
    return item;
}
async function playLiveStream(){
    let streamId = await determineClosestStream();
    switchStream(streamId);
    showStreamToggle();
    removeClass("bar-player-wrapper", "closed");
    updateSliderVariables()
    playStream();
}

async function switchStream(streamId){ //Caled ny the toggle buttons and the play live stream button.
    const wasPlaying = !stream.paused;
    // Save preference to localStorage
    localStorage.setItem('preferredStreamId', streamId);

    const sourceEl = stream.getElementsByTagName('source')[0];
    if (!sourceEl) return;

    const targetStreamUrl = STREAM_CONFIG[streamId].url;
  
    saveCurrentProgress();
    currentEpisodeUrl = null;
    pendingEpisodeUrl = null;
    setEpisodeSeekHandlers(false);
    renderMyList();

    sourceEl.setAttribute('src', targetStreamUrl);
    streamFullTime = 0;
    streamTitle = 'Rádio Seara Ao Vivo';
    
    stream.load();
    applyPlaybackRate(1); // The live stream always plays at normal speed.

    if (wasPlaying) {
        playStream();
    } else if (liveListening) {
        stopLiveAnalytics();
    }
    updateLiveStreamUI(streamId);
}
// Update UI elements for live stream
function updateLiveStreamUI(streamId) {
    const config = STREAM_CONFIG[streamId];
    const playerTitle = document.getElementById("bar-player-title");
    const playerSubtitle = document.getElementById("bar-player-subtitle");
    const totalTime = document.getElementById("total-time");
    const artwork = document.getElementById("bar-player-artwork");

    if (playerTitle) {
        playerTitle.textContent = "Rádio Seara Ao Vivo";
    }
    if (playerSubtitle) {
        playerSubtitle.textContent = config.name;
    }
    if (totalTime) {
        totalTime.textContent = "--:--";
    }
    if (artwork) {
        artwork.setAttribute('src', LIVE_STREAM_ARTWORK);
    }

    // Update Media Session metadata
    if ('mediaSession' in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({
            title: 'Rádio Seara',
            artist: config.name,
            artwork: [
                {
                    src: LIVE_STREAM_ARTWORK,
                    sizes: '256x256',
                    type: 'image/webp'
                },
                {
                    src: LIVE_STREAM_ARTWORK,
                    sizes: '512x512',
                    type: 'image/webp'
                }
            ]
        });
    }
    
    // Update toggle button states
    updateStreamToggleUI(streamId);
}

function toggleStream(playButton){
    if (stream.paused){
        playStream()
        showLoadingIndicator();
    }
    else{
        pauseStream()
    }
}
function playStream(){
    if (scrubUpdater) {
        clearInterval(scrubUpdater);
    }
    addClass("bar-play-button", "playing");
    // A dead live connection cannot be resumed with play() alone — open a new request.
    if (isLiveAudio() && (stream.error || stream.ended || stream.readyState === 0)) {
        reloadLiveSource();
    }
    showLoadingIndicator();
    stream.play().then(() => {
        hideLoadingIndicator();
        if (isLiveAudio()) startLiveAnalytics();
    }).catch(() => {
        if (isLiveAudio()) scheduleLiveReconnect();
    });
    scrubUpdater = window.setInterval(updateScrubber, 1000);
}

function pauseStream(){
    resetLiveReconnect();
    removeClass("bar-play-button", "playing");
    stream.pause();
    clearInterval(scrubUpdater);
    // Hide loading indicator when paused
    hideLoadingIndicator();
    if (isLiveAudio()) stopLiveAnalytics();
}

// Helper function to update Media Session metadata for episodes
function updateMediaSessionForEpisode(title, programName, artworkUrl) {
    if ('mediaSession' in navigator) {
        const resolvedArtwork = artworkUrl && artworkUrl.trim() !== "" ? artworkUrl : LIVE_STREAM_ARTWORK;
        navigator.mediaSession.metadata = new MediaMetadata({
            title: title,
            artist: programName,
            album: 'Rádio Seara',
            artwork: [
                {
                    src: resolvedArtwork,
                    sizes: '256x256',
                    type: 'image/webp'
                },
                {
                    src: resolvedArtwork,
                    sizes: '512x512',
                    type: 'image/webp'
                }
            ]
        });
    }
}

function showStreamToggle() {
    const scrubber = document.getElementById("scrubber");
    const toggleWrapper = document.getElementById("stream-toggle-wrapper");
    if (scrubber) {
        addClass("scrubber", "hidden");
    }
    addClass("episode-controls", "hidden");
    if (toggleWrapper) {
        removeClass("stream-toggle-wrapper", "hidden");
    }
}

function showScrubber() {
    const scrubber = document.getElementById("scrubber");
    const toggleWrapper = document.getElementById("stream-toggle-wrapper");
    if (scrubber) {
        removeClass("scrubber", "hidden");
    }
    removeClass("episode-controls", "hidden");
    if (toggleWrapper) {
        addClass("stream-toggle-wrapper", "hidden");
    }
}

// Update toggle button active states
function updateStreamToggleUI(activeStreamId) {
    const btn102 = document.getElementById("stream-toggle-102");
    const btn104 = document.getElementById("stream-toggle-104");
    
    if (btn102) {
        if (activeStreamId === '102') {
            btn102.classList.add('active');
        } else {
            btn102.classList.remove('active');
        }
    }
    
    if (btn104) {
        if (activeStreamId === '104') {
            btn104.classList.add('active');
        } else {
            btn104.classList.remove('active');
        }
    }
}

function playEpisode(audioUrl, title, time, programName, imageUrl){
    removeClass("bar-player-wrapper", "closed");
    var player = document.getElementById("player");
    var playerTitle = document.getElementById("bar-player-title");
    var playerSubtitle = document.getElementById("bar-player-subtitle");
    var totalTime = document.getElementById("total-time");
    var artwork = document.getElementById("bar-player-artwork");
    
    if (!player || !playerTitle || !totalTime) {
        console.error('Player elements not found');
        return;
    }

    saveCurrentProgress();
    stopLiveAnalytics();
    currentEpisodeUrl = null;
    pendingEpisodeUrl = audioUrl;
    currentEpisodeMeta = {
        url: audioUrl,
        path: episodePathFor(audioUrl),
        program: programName || '',
        episode: title || '',
    };
    // Picking up where the listener stopped continues the earlier play: don't count
    // it again, and don't resend the milestones that session already passed.
    const saved = loadProgress()[audioUrl];
    const passed = new Set();
    if (saved && isUnfinished(saved)) {
        EPISODE_MILESTONES.forEach(([mark, name]) => saved.t / saved.d >= mark && passed.add(name));
        pendingPlay = null;
    } else {
        pendingPlay = { meta: currentEpisodeMeta, listened: 0, last: null };
    }
    episodeMilestonesSent[audioUrl] = passed;
    renderMyList();

    player.getElementsByTagName('source')[0].setAttribute('src', audioUrl);
    playerTitle.innerHTML = title;
    if (playerSubtitle) {
        playerSubtitle.textContent = programName || '';
    }
    var formattedTime = new Date(time * 1000).toISOString().substr(11, 8)
    if (formattedTime.substr(0,2) == "00") {
        formattedTime = formattedTime.substr(3, formattedTime.length - 3)
    }
    totalTime.innerHTML = formattedTime
    streamFullTime = time
    streamTitle = title;
    updateSliderVariables();  //The episode title can change the scrubber slider's length.

    if (artwork) {
        if (imageUrl && imageUrl.trim() !== "") {
            artwork.setAttribute('src', imageUrl);
        } else {
            artwork.setAttribute('src', LIVE_STREAM_ARTWORK);
        }
    }
    
    // Show scrubber for episodes
    showScrubber();
    
    // Update Media Session metadata for lock screen
    updateMediaSessionForEpisode(title, programName, imageUrl);
    setEpisodeSeekHandlers(true);
    
    stream.load();
    applyPlaybackRate(savedPlaybackRate());
    playStream()
}

function minimizePlayer(){
    document.getElementById("bar-player-wrapper").classList.remove("full");
    enableScrolling();
}

function expandPlayer(){
    const vw = Math.max(document.documentElement.clientWidth || 0, window.innerWidth || 0)
    var target = event.target ? event.target : event.srcElement;
    if (vw < 768 && target.id != "bar-play-button") {
        if (target.classList.contains("close")){}
        else{
            if(document.getElementById("bar-player-wrapper").classList.contains("full")){}
            else{
                document.getElementById("bar-player-wrapper").classList.add("full");
                disableScrolling();
                updateSliderVariables();
            }
        }
    }
}

function closePlayer(button){
    if(button.parentElement.classList.contains("full")){
        minimizePlayer()
    }else{
        button.parentElement.classList.add("closed");
        pauseStream();
    }
}

function updateSliderVariables(){  //On small screens, the scrubber and volume sliders are hidden until the player is expanded.  So the boundingrect variables of their elements need to be updated so that they are not zero.
    scrubberHandleDiameter = document.getElementById("scrubber-handle").getBoundingClientRect().width - 2;
    scrubberRect = scrubberContainer.getBoundingClientRect();
    volumeHandleDiameter = document.getElementById("volume-handle").getBoundingClientRect().width - 2;
    volumeRect = volumeContainer.getBoundingClientRect();
}

/*Begin scrubber slider code*/
//const scrubberWrapper = document.getElementById("scrubber");

var scrubberActiveRange;
var scrubberContainer;
var scrubberHandleDiameter;
var scrubberRect;

if (document.getElementById("scrubber-slider")){
    scrubberActiveRange = document.getElementById("scrubber-active-range");
    scrubberContainer = document.getElementById("scrubber-slider");
    scrubberHandleDiameter = document.getElementById("scrubber-handle").getBoundingClientRect().width - 2;
    scrubberRect = scrubberContainer.getBoundingClientRect();
}

function updateScrubber(){
    // Only update scrubber if playing an episode (live stream has no scrubber)
    if (streamFullTime > 0 && scrubberRect) {
    let x = stream.currentTime / streamFullTime * (scrubberRect.width - scrubberHandleDiameter) + scrubberHandleDiameter
    scrubberActiveRange.style.width = x + "px"
    displayFormattedCurrentTime(stream.currentTime)
    }
    if (Date.now() - lastProgressSave > PROGRESS_SAVE_INTERVAL) {
        saveCurrentProgress();
    }
}

function formatTime(seconds){
    var formattedTime = new Date(seconds * 1000).toISOString().substr(11, 8)
    if (formattedTime.substr(0,2) == "00") {
        formattedTime = formattedTime.substr(3, formattedTime.length - 3)
    }
    return formattedTime
}

function displayFormattedCurrentTime(seconds){
    document.getElementById("current-time").innerHTML = formatTime(seconds)
}

if (document.getElementById("scrubber-slider")){
    var scrubberMouseIsDown = false;

    window.addEventListener("mouseup", scrubberUp);
    window.addEventListener("touchend", scrubberUp);
    scrubberContainer.addEventListener("touchstart", scrubberDown);
    scrubberContainer.addEventListener("mousedown", scrubberDown);
    scrubberContainer.addEventListener("mousedown", scrubberSlide);
    scrubberContainer.addEventListener("touchmove", scrubberSlide);
    scrubberContainer.addEventListener("mousemove", scrubberSlide);
    window.addEventListener("mousemove", scrubberSlide);
}

function scrubberDown() {
    scrubberMouseIsDown = true;
}

function scrubberUp() {
    scrubberMouseIsDown = false;
}

function scrubberSlide(event) {
    if (scrubberMouseIsDown) {
        var clientX = 0;
        if (typeof event.touches != "undefined") { //Is this a touch event?
            clientX = event.touches[0].clientX;
        }
        else{ //This is a click event.
            clientX = event.clientX;
        }

        let x = Math.floor(clientX - scrubberRect.left + scrubberHandleDiameter/2);

        if (x < scrubberHandleDiameter) x = scrubberHandleDiameter; // check if it's too far left
        if (x > scrubberRect.width) x = scrubberRect.width; // check if it's too far right

        scrubberActiveRange.style.width = x + 'px';
        stream.currentTime = Math.floor((x -  scrubberHandleDiameter)/(scrubberRect.width - scrubberHandleDiameter)* streamFullTime)
        displayFormattedCurrentTime(stream.currentTime)
    }
}

/*End scrubber slider code*/

/*Begin volume slider code*/

const volumeWrapper = document.getElementById("volume");
const volumeActiveRange = document.getElementById("volume-active-range");
const volumeContainer = document.getElementById("volume-slider");
var volumeHandleDiameter = document.getElementById("volume-handle").getBoundingClientRect().width - 2;
var volumeRect = volumeContainer.getBoundingClientRect();

let mouseIsDown = false;

window.addEventListener("mouseup", up);
window.addEventListener("touchend", up);
volumeContainer.addEventListener("touchstart", down);
volumeContainer.addEventListener("mousedown", down);
volumeContainer.addEventListener("touchmove", volumeSlide);
volumeContainer.addEventListener("mousemove", volumeSlide);
window.addEventListener("mousemove", volumeSlide);
document.onselectstart = () => {
    if (mouseIsDown || scrubberMouseIsDown){
        return false;// cancel selection
    }
};

function down(event) {
    mouseIsDown = true;
    if (typeof event.touches != "undefined") {
        disableScrolling();
    }
    volumeSlide(event)
}

function up(event) {
    if (mouseIsDown  && typeof event.touches != "undefined"){
        enableScrolling();
    }
    mouseIsDown = false;
}

function volumeSlide(event) {
    if (mouseIsDown) {
        if (volumeWrapper.classList.contains("horizontal")){
            var clientX = 0;
            if (typeof event.touches != "undefined") { //Is this a touch event?
                clientX = event.touches[0].clientX;
            }
            else{ //This is a click event.
                clientX = event.clientX;
            }
            let x = Math.floor(clientX - volumeRect.left + volumeHandleDiameter/2);
            if (x < volumeHandleDiameter) x = volumeHandleDiameter; // check if it's too low
            if (x > volumeRect.width) x = volumeRect.width; // check if it's too high
            volumeActiveRange.style.width = x + 'px';
            stream.volume = (x - volumeHandleDiameter)/(volumeRect.width - volumeHandleDiameter)
        }
        else{
            var clientY = 0;
            if (typeof event.touches != "undefined") { //Is this a touch event?
                clientY = event.touches[0].clientY - document.body.top;//Window clientY is to resolve issue created by disableing scrolling on touch screens.
            }
            else{ //This is a click event.
                clientY = event.clientY + window.scrollY;
            }
            let y = Math.floor(clientY - volumeRect.top - volumeHandleDiameter/2);
            if (y < 0) y = 0; // check if it's too low
            if (y > volumeRect.height - volumeHandleDiameter) y = volumeRect.height - volumeHandleDiameter; // check if it's too high
            volumeActiveRange.style.height = volumeRect.height - y + 'px';
            stream.volume = (volumeRect.height - y - volumeHandleDiameter)/(volumeRect.height - volumeHandleDiameter)
        }
    }
}

//Mark: Misc. Functions

function shareUrl(url, title){
    var dialog = document.getElementById("share-dialog")
    var fb = document.getElementById("fb-share")
    var wa = document.getElementById("wa-share")
    var twitter = document.getElementById("twitter-share")
    var email = document.getElementById("email-share")
    var titleSpan = document.getElementById("share-title")

    fb.href = "https://www.facebook.com/sharer/sharer.php?u=" + encodeURI(url)
    wa.href = "whatsapp://send?text=" + url
    twitter.href = "https://twitter.com/intent/tweet?text=" + encodeURI(url)
    email.href = "mailto:?subject=Veja%20o%20que%20eu%20descrobi!&body=" + url
    titleSpan.innerHTML = title

    dialog.classList.remove("hidden")
    disableScrolling();
    const card = [...document.querySelectorAll('[data-audio-url], [data-path]')].find(el =>
        (el.dataset.path && url.includes(el.dataset.path)) || el.dataset.title === title);
    trackEpisodeAction('compartilhar', card || { path: url, episode: title || '' });
}

function investirFinanceiramente(){
  var dialog = document.getElementById("investir-dialog")
  dialog.classList.remove("hidden")
  disableScrolling();
}

function copyToClipboard(string) {
  let textarea;
  let result;

  try {
    textarea = document.createElement('textarea');
    textarea.setAttribute('readonly', true);
    textarea.setAttribute('contenteditable', true);
    textarea.style.position = 'fixed'; // prevent scroll from jumping to the bottom when focus is set.
    textarea.value = string;

    document.body.appendChild(textarea);

    textarea.focus();
    textarea.select();

    const range = document.createRange();
    range.selectNodeContents(textarea);

    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    textarea.setSelectionRange(0, textarea.value.length);
    result = document.execCommand('copy');
  } catch (err) {
    console.error(err);
    result = null;
  } finally {
    document.body.removeChild(textarea);
  }

  // manual copy fallback using prompt
  if (!result) {
    const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
    const copyHotkey = isMac ? '⌘C' : 'CTRL+C';
    result = prompt(`Precione ${copyHotkey}`, string); // eslint-disable-line no-alert
    if (!result) {
      return false;
    }
  }
    confirmPixCopied()
  return true;
}

var copiarButtonText;
function confirmPixCopied(){
  var button = document.getElementById("pix-copia-cola")
    copiarButtonText = button.getElementsByTagName("span")[0].innerHTML
  button.getElementsByTagName("span")[0].innerHTML = "COPIADO!"
  addClass("pix-copia-cola", "copiado")
  setTimeout(returnPixButtonState, 1500)
}

function returnPixButtonState(){
  var button = document.getElementById("pix-copia-cola")
  button.getElementsByTagName("span")[0].innerHTML = copiarButtonText
  removeClass("pix-copia-cola", "copiado")
}

function closeDialog(button){
    button.parentElement.parentElement.classList.add("hidden");
    enableScrolling();
}

function disableScrolling(){
    const scrollY = window.scrollY;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;

    document.body.dataset.scrollY = scrollY;
    document.body.style.top = `-${scrollY}px`;
    document.body.style.position = 'fixed';
    document.body.style.width = '100%';

    if (scrollbarWidth > 0) {
        document.body.style.left = `-${scrollbarWidth/2}px`;
        const barPlayer = document.getElementById('bar-player-wrapper');
        if (barPlayer) {
            barPlayer.style.paddingRight = `${scrollbarWidth}px`;
        }
    }
}

function enableScrolling(){
    const scrollY = parseInt(document.body.dataset.scrollY || '0', 10);

    document.body.style.position = '';
    document.body.style.top = '';
    document.body.style.width = '';
    document.body.style.paddingRight = '';
    delete document.body.dataset.scrollY;

    const barPlayer = document.getElementById('bar-player-wrapper');
    if (barPlayer) {
        barPlayer.style.paddingRight = '';
    }

    window.scrollTo(0, scrollY);
}

function addClass(id, newclass){
    const element = document.getElementById(id);
    if (element) {
        element.classList.add(newclass);
    }
}

function removeClass(id, oldclass){
    const element = document.getElementById(id);
    if (element) {
        element.classList.remove(oldclass);
    }
}
