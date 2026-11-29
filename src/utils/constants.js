export const GAME_CONFIG = {
    WIDTH: 1280,
    HEIGHT: 720,
    BACKGROUND_COLOR: '#1a0a00',
    TILE_SIZE: 32,
    GRAVITY: 800,
};

export const PLAYER_CONFIG = {
    SPEED: 280,
    JUMP_FORCE: -480,
    MAX_HEALTH: 100,
    MAX_RAD: 100,
    WIDTH: 22,
    HEIGHT: 34,
    COLOR: 0x44aa44,
    WALL_CLING_DURATION: 2000,
    WALL_CLING_FALL_SPEED: 50,
    SLIDE_SPEED: 500,
    SLIDE_DURATION: 350,
    SLIDE_QUICKDRAW_MS: 800,
    SLIDE_RELOAD_RUSH: 0.5,
    SLIDE_SPREAD_MULT: 0.3,
    CLING_SPREAD_MULT: 0.45,
    SPAWN_SHIELD_MS: 1500,
    COYOTE_MS: 100,
    JUMP_BUFFER_MS: 140,
};

// How many AI raiders each local mode spawns (player 0 is always human).
export const BOT_CONFIG = {
    practice: 3,
    ffa: 5,
};

export const GRAPPLE_CONFIG = {
    SPEED: 1200,
    MAX_DISTANCE: 500,
    PULL_FORCE: 900,
    COOLDOWN: 400,
    COLOR: 0xccaa44,
    WIDTH: 3,
};

export const WEAPON_CONFIG = {
    SCRAP_RIFLE: {
        name: 'Scrap Rifle',
        damage: 13,
        fireRate: 300,
        bulletSpeed: 800,
        bulletLifetime: 2000,
        spread: 0.05,
        ammo: 30,
        recoil: 80,
        color: 0xffaa00,
        sprite: 'weapon_rifle',
        reloadTime: 1400,
    },
    NAIL_GUN: {
        name: 'Nail Gun',
        damage: 6,
        fireRate: 110,
        bulletSpeed: 1000,
        bulletLifetime: 1300,
        spread: 0.12,
        ammo: 60,
        recoil: 30,
        color: 0xcccccc,
        sprite: 'weapon_naigun',
        reloadTime: 1800,
    },
    PIPE_BOMB: {
        name: 'Pipe Bomb',
        damage: 75,
        fireRate: 1500,
        bulletSpeed: 400,
        bulletLifetime: 8000,
        spread: 0,
        ammo: 5,
        recoil: 200,
        color: 0xff4400,
        explosive: true,
        explosionRadius: 90,
        sprite: 'weapon_pipebomb',
        reloadTime: 2500,
    },
    ACID_SPRAYER: {
        name: 'Acid Sprayer',
        damage: 3,
        fireRate: 65,
        bulletSpeed: 500,
        bulletLifetime: 900,
        spread: 0.32,
        ammo: 100,
        recoil: 10,
        color: 0x44ff44,
        sprite: 'weapon_acid',
        reloadTime: 2200,
    },
};

// Radiation is a slow pressure mechanic: exposure builds while you stand in a
// zone, damage scales with exposure, and periodic rad storms raise the stakes.
export const RAD_CONFIG = {
    DAMAGE_PER_SECOND: 6,
    EXPOSURE_RATE: 45,      // exposure points gained per second inside a zone
    EXPOSURE_DECAY: 25,     // exposure points lost per second outside a zone
    MAX_EXPOSURE: 100,
    STORM_INTERVAL: 30,     // seconds between storms
    STORM_DURATION: 10,     // seconds a storm lasts
    STORM_MULTIPLIER: 2,
};

// True while a rad storm is scheduled, based on match start time. Shared by the
// client and the server so both apply the same multiplier window.
export function isStormActive(gameStartTime, now = Date.now()) {
    if (!gameStartTime) return false;
    const elapsed = (now - gameStartTime) / 1000;
    if (elapsed <= 0) return false;
    // Storms land at the END of each cycle: 20s of calm, then a 10s storm.
    // This keeps every match from opening inside a storm (elapsed ~0).
    return (elapsed % RAD_CONFIG.STORM_INTERVAL) >= (RAD_CONFIG.STORM_INTERVAL - RAD_CONFIG.STORM_DURATION);
}

// Mid-match scrap bench. Upgrades only touch client-side stats (ammo, reload,
// movement) so offline and server-authoritative online stay in sync without a
// protocol change; damage and HP remain server-owned.
export const CRAFT_CONFIG = {
    STARTING_SCRAP: 0,
    SCRAP_PER_KILL: 1,
    UPGRADES: {
        RELOAD: { name: 'QUICK HANDS', desc: 'Reload 25% faster per level', cost: 3, maxLevel: 2 },
        MAG: { name: 'EXTENDED MAGS', desc: '+50% magazine per level', cost: 3, maxLevel: 2 },
        SPEED: { name: 'LIGHT FRAME', desc: '+8% move speed per level', cost: 3, maxLevel: 2 },
    },
};

export const COLORS = {
    BACKGROUND: 0x1a0a00,
    GROUND: 0x3d2b1f,
    GROUND_TOP: 0x5c4033,
    WALL: 0x2a1a10,
    RAD_ZONE: 0x44ff0033,
    RAD_GLOW: 0x44ff00,
    PLAYER_1: 0x44aa44,
    PLAYER_2: 0xaa4444,
    PLAYER_3: 0x4444aa,
    PLAYER_4: 0xaaaa44,
    PLAYER_5: 0xaa44aa,
    PLAYER_6: 0x44aaaa,
    BULLET: 0xffaa00,
    GRAPPLE: 0xccaa44,
    HEALTH_BAR: 0x44cc44,
    RAD_BAR: 0x44ff44,
    UI_BG: 0x000000,
    UI_TEXT: '#e0d0c0',
};
