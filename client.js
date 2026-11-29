import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

// ===========================
// Group 5 — Frictionless browser auth (Session identity)
// ===========================
const LS_AUTH_DATA = 'prophunt.auth';
const LS_AUTH_USERNAME = 'prophunt.username';
const LS_AUTH_TOKEN = 'prophunt.sessionToken';

function saveAuth(username, token) {
  if (!username || !token) return;
  try {
    localStorage.setItem(LS_AUTH_DATA, JSON.stringify({ username, sessionToken: token }));
    localStorage.setItem(LS_AUTH_USERNAME, username);
    localStorage.setItem(LS_AUTH_TOKEN, token);
  } catch (e) {}
}

function getSavedAuth() {
  try {
    const raw = localStorage.getItem(LS_AUTH_DATA);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.username && parsed.sessionToken) return parsed;
    }
    const u = localStorage.getItem(LS_AUTH_USERNAME);
    const t = localStorage.getItem(LS_AUTH_TOKEN);
    if (u && t) return { username: u, sessionToken: t };
  } catch (e) {}
  return null;
}

function clearAuth() {
  try {
    localStorage.removeItem(LS_AUTH_DATA);
    localStorage.removeItem(LS_AUTH_USERNAME);
    localStorage.removeItem(LS_AUTH_TOKEN);
    localStorage.removeItem('prophunt.playerId');
  } catch (e) {}
}

const _initialSavedAuth = getSavedAuth();
let isAuthPending = !!(_initialSavedAuth && _initialSavedAuth.username && _initialSavedAuth.sessionToken);

let persistentPlayerId = null;
try {
  persistentPlayerId = localStorage.getItem('prophunt.playerId') || sessionStorage.getItem('propHuntPlayerId');
} catch (e) {}
if (!persistentPlayerId) {
  persistentPlayerId = 'player_' + Math.random().toString(36).substring(2, 11);
  try {
    sessionStorage.setItem('propHuntPlayerId', persistentPlayerId);
  } catch (err) {
    persistentPlayerId = 'player_' + Math.random().toString(36).substring(2, 11);
  }
}

// ===========================
// Constants & State
// ===========================
const PLAYER_RADIUS = 15;
const ZONE_DEFINITIONS = {
  oldCityCenter: { id: 'oldCityCenter', name: 'The Old City Center', minX: 0, maxX: 3000, minZ: 0, maxZ: 3000 },
  historicRuralEdge: { id: 'historicRuralEdge', name: 'The Historic & Rural Edge', minX: 0, maxX: 3000, minZ: 3000, maxZ: 7000 },
  industrialWorkingDistrict: { id: 'industrialWorkingDistrict', name: 'The Industrial Working District', minX: 3000, maxX: 6000, minZ: 0, maxZ: 3000 },
  miningForgeHub: { id: 'miningForgeHub', name: 'The Mining & Forge Hub', minX: 6000, maxX: 9000, minZ: 0, maxZ: 7000 },
  massiveTransitCorridor: { id: 'massiveTransitCorridor', name: 'The Massive Transit Corridor', minX: 3000, maxX: 6000, minZ: 3000, maxZ: 7000 },
  giantSouthernBorder: { id: 'giantSouthernBorder', name: 'The Giant Southern Border', minX: 0, maxX: 9000, minZ: 7000, maxZ: 9000 }
};
let currentZone = ZONE_DEFINITIONS.oldCityCenter;
let zoneVisualGroup = null;
const PLAYER_RADIUS_3D = 8;
const PLAYER_EYE_HEIGHT = 12;
const STANDING_EYE_HEIGHT = PLAYER_EYE_HEIGHT; // 12 units
const CHARACTER_TARGET_HEIGHT = STANDING_EYE_HEIGHT * 1.1; // 13.2 units (standingEyeHeight * 1.1 for direct eye-to-eye alignment)
const PLAYER_HEIGHT_3D = CHARACTER_TARGET_HEIGHT;
const BADGE_HEIGHT = CHARACTER_TARGET_HEIGHT * 1.12; // ~14.78 units cleanly above character head

const CROUCH_EYE_HEIGHT = PLAYER_EYE_HEIGHT / 2;
const CROUCH_LERP_SPEED = 10;
export let propTargetEyeHeight = STANDING_EYE_HEIGHT;
export let currentPropEyeHeight = STANDING_EYE_HEIGHT;
window.propTargetEyeHeight = propTargetEyeHeight;
window.currentPropEyeHeight = currentPropEyeHeight;

const HEAL_CHANNEL_MS = 5000;

const WEAPONS = {
  primary:   { name: 'Primary',   damage: 25, ammo: 5,  fireRateMs: 800, reloadMs: 2000 },
  secondary: { name: 'Secondary', damage: 12.5, ammo: 12, fireRateMs: 150, reloadMs: 2000 }
};
const RELOAD_DURATION_MS = 2000;

const GRAVITY = 90;
const JUMP_VELOCITY = 50;
const MAX_FRAME_DT = 0.05;

const DEFAULT_FOV = 75;
const ADS_FOV = 40;
const ADS_LERP_SPEED = 12;

const MOVE_SPEED = 4;
const DISGUISE_RADIUS = 50;
const TRACER_LIFETIME_MS = 150;
const TRACER_RADIUS = 1.6;
const GRID_SIZE = 100;
const WALL_HEIGHT = 40;
const GLASS_HEIGHT = 40;
const PROP_HEIGHT = 18;

const CRATE_MODEL_URL = 'Crate.glb';
const mapModelCache = {};
const mapModelLoadPromises = {};

let socket = null;
let myId = null;
let players = {};
let npcs = {};
let npcMeshes = {};
let lootDrops = {};
let lootMeshes = {};
let props = [];
let map = [];

let worldWidth = 3000;
let worldHeight = 3000;
let localX = 0;
let localZ = 0;

let velocityY = 0;
let jumpOffset = 0;
let isGrounded = true;

const terrainRaycaster = new THREE.Raycaster();
const DOWN_VECTOR = new THREE.Vector3(0, -1, 0);
const rayOrigin = new THREE.Vector3();

const RAY_START_HEIGHT = 200;
const RAY_MAX_DISTANCE = 400;
const FLOOR_LERP_SPEED = 12;
const MAX_STEP_UP = 25;

let currentFloorHeight = 0;
let smoothedFloorHeight = 0;
let lastFloorSampleX = null;
let lastFloorSampleZ = null;

function resetFloorTracking() {
  lastFloorSampleX = null;
  lastFloorSampleZ = null;
  currentFloorHeight = 0;
  smoothedFloorHeight = 0;
  jumpOffset = 0;
  velocityY = 0;
  isGrounded = true;
  wasInAir = false; // A respawn/teleport is not a landing — prevents a false landing sound
  propTargetEyeHeight = STANDING_EYE_HEIGHT;
  currentPropEyeHeight = STANDING_EYE_HEIGHT;
}

let isCrouching = false;
let crouchAmount = 0;
let isHealing = false;
let healStartedAt = 0;
let myIsHealing = false;
let myIsPropHealing = false;
let myIsPassiveHealing = false;
let myHealCooldownRemaining = 0;
let healInterruptedUntil = 0;

let equippedWeapon = 'primary';
let ammo = { primary: WEAPONS.primary.ammo, secondary: WEAPONS.secondary.ammo };
let lastShotTimeByWeapon = { primary: 0, secondary: 0 };
let isReloading = false;
let reloadEndsAt = 0;
let isAiming = false;

let lastSentX = null;
let lastSentY = null;
let lastSentZ = null;

let isDisguised = false;
let myRole = null;
let amAlive = true;
let hasJoined = false;
let myHealth = 100;

// Prop disguise hotbar state
export let selectedDisguiseProp = null;
window.selectedDisguiseProp = null;
let currentDisguiseProps = [];
let selectedDisguisePropIndex = -1;
let currentDisguisePage = 0;
const PROPS_PER_PAGE = 15;
let lastPropHotbarActive = null;

const DEFAULT_FALLBACK_DISGUISE_PROPS = [
  { name: 'Barrel1', modelPath: 'Barrel1.glb' },
  { name: 'Barrel2', modelPath: 'Barrel2.glb' },
  { name: 'Barrel3', modelPath: 'Barrel3.glb' },
  { name: 'Crate Lettuce', modelPath: 'Crate Lettuce.glb' },
  { name: 'Crate of Carrots', modelPath: 'Crate of Carrots.glb' },
  { name: 'Crate of Onions', modelPath: 'Crate of Onions.glb' },
  { name: 'Crate of Potatoes', modelPath: 'Crate of Potatoes.glb' },
  { name: 'Crate of Tomatoes', modelPath: 'Crate of Tomatoes.glb' },
  { name: 'Wooden Pallet', modelPath: 'Wooden Pallet.glb' },
  { name: '1Fence', modelPath: '1Fence.glb' },
  { name: '1Grass', modelPath: '1Grass.glb' },
  { name: '1grassmix', modelPath: '1grassmix.glb' },
  { name: '2Grass', modelPath: '2Grass.glb' },
  { name: '3Grass', modelPath: '3Grass.glb' },
  { name: '4Grass', modelPath: '4Grass.glb' },
  { name: 'Bench1', modelPath: 'Bench1.glb' },
  { name: 'Bench2', modelPath: 'Bench2.glb' },
  { name: 'Broken_Cart', modelPath: 'Broken_Cart.glb' },
  { name: 'cart', modelPath: 'cart.glb' },
  { name: 'Crate', modelPath: 'Crate.glb' },
  { name: 'Pallet_Broken', modelPath: 'Pallet_Broken.glb' },
  { name: 'Path_Straight', modelPath: 'Path_Straight.glb' },
  { name: 'Rock_Path_Round_Wide', modelPath: 'Rock_Path_Round_Wide.glb' },
  { name: 'Rock_Path_Square_Wide', modelPath: 'Rock_Path_Square_Wide.glb' },
  { name: 'Small_table', modelPath: 'Small_table.glb' },
  { name: 'Stone_Walkway', modelPath: 'Stone_Walkway.glb' },
  { name: 'Table', modelPath: 'Table.glb' },
  { name: 'Tree_branches', modelPath: 'Tree_branches.glb' },
  { name: 'Wood_Log', modelPath: 'Wood_Log.glb' },
  { name: 'TreeStump', modelPath: 'TreeStump.glb' }
];

const LOBBY_COMPUTER_X = 50000;
const LOBBY_COMPUTER_Z = 50000;
const LOBBY_COMPUTER_INTERACT_DISTANCE = 60;
const LOBBY_TRUNK_COLLISION_RADIUS = 8.6; // Reduced by ~12.2% from 9.8 to tightly hug trunk & inner root base
const lobbyObstacleColliders = [
  // 8 Weathered & broken graves (tombstones & crosses) - tightly hugging actual stone geometry
  { x: 50030, z: 49870, radius: 2.3 }, // North grave (tall weathered arch)
  { x: 49975, z: 50135, radius: 2.3 }, // South grave (tall weathered cross)
  { x: 50140, z: 50020, radius: 2.3 }, // East grave (weathered chipped slab)
  { x: 49865, z: 50030, radius: 2.3 }, // West grave (heavily broken cross)
  { x: 49920, z: 49870, radius: 2.3 }, // North-West grave (heavily broken snapped slab)
  { x: 50075, z: 49880, radius: 2.3 }, // North-East grave (weathered cross)
  { x: 50060, z: 50130, radius: 2.3 }, // South-East grave (heavily broken diagonal slab)
  { x: 50125, z: 49955, radius: 2.3 }, // East-North grave (weathered arch)
  // 4 Inside dead tree trunks - tightly hugging trunk geometry
  { x: 50125, z: 50120, radius: 2.4 }, // South-East tree
  { x: 50120, z: 49885, radius: 2.4 }, // North-East tree
  { x: 49880, z: 49890, radius: 2.4 }, // North-West tree
  { x: 49870, z: 50115, radius: 2.4 }  // South-West tree
];
const LOBBY_OBSTACLE_COLLIDERS = lobbyObstacleColliders;
const DEFAULT_PRIVATE_TIME_LIMIT = 300;

let selectedTimeLimit = DEFAULT_PRIVATE_TIME_LIMIT;
let roomSettingsZoneId = 'oldCityCenter';
let lobbyMapName = 'The Old City Center';
let hostSettingsOpen = false;
let nearLobbyComputer = false;

let timeLeft = 300;
let matchState = 'waiting';
let isPrivateRoom = false;
let isRoomHost = false;
let myIsHost = false;
let currentRoomCode = null;

const LOBBY_AREA = { id: 'stagingLobby', name: 'Staging Ground', minX: 49800, maxX: 50200, minZ: 49800, maxZ: 50200 };
let originalDuration = 300;
let intermissionSeconds = 10;
let intermissionCountdownInterval = null;

const keys = { w: false, a: false, s: false, d: false, space: false };
let damageFlashAlpha = 0;
let disguiseBreakNotification = 0;
let lastLeaderboardEntries = [];

const STORE_CATALOG = {
  Casual_Character: { id: 'Casual_Character', name: 'Casual Character', file: 'Casual_Character.glb', cost: 0, type: 'skin', slot: 'equippedSkin', color: null, tracer: null, starter: true, gender: 'male',   stats: 'Free male starter uniform.' },
  Casual_w:         { id: 'Casual_w',         name: 'Casual Female',    file: 'Casual_w.glb',         cost: 0, type: 'skin', slot: 'equippedSkin', color: null, tracer: null, starter: true, gender: 'female', stats: 'Free female starter uniform.' },
  Beach_Character:    { id: 'Beach_Character',    name: 'Beach Character',         file: 'Beach_Character.glb',    cost: 500,  type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'Sun-bleached boardwalk fit.' },
  Casual_w2:          { id: 'Casual_w2',          name: 'Casual Female 2',         file: 'Casual_w2.glb',          cost: 500,  type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'Alternate casual streetwear cut.' },
  Farmer:             { id: 'Farmer',             name: 'Farmer',                  file: 'Farmer.glb',             cost: 600,  type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'Dusty overalls from the rural edge.' },
  Hoodie_Character:   { id: 'Hoodie_Character',   name: 'Hoodie Character',        file: 'Hoodie_Character.glb',   cost: 600,  type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'Low-profile hoodie for quiet hunts.' },
  Worker:             { id: 'Worker',             name: 'Worker',                  file: 'Worker.glb',             cost: 600,  type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'High-vis industrial district uniform.' },
  Worker_w:           { id: 'Worker_w',           name: 'Worker Female',           file: 'Worker_w.glb',           cost: 600,  type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'High-vis industrial district uniform.' },
  Adventurer:         { id: 'Adventurer',         name: 'Adventurer',              file: 'Adventurer.glb',         cost: 650,  type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'Field-ready explorer kit.' },
  Business_Man:       { id: 'Business_Man',       name: 'Business Man',            file: 'Business_Man.glb',       cost: 700,  type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'Sharp suit, sharper aim.' },
  Adventurer_w:       { id: 'Adventurer_w',       name: 'Adventurer Female',       file: 'Adventurer_w.glb',       cost: 750,  type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'Field-ready explorer kit.' },
  Punk:               { id: 'Punk',               name: 'Punk',                    file: 'Punk.glb',               cost: 800,  type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'Studs, spikes and bad attitude.' },
  Suit_w:             { id: 'Suit_w',             name: 'Suit Female',             file: 'Suit_w.glb',             cost: 800,  type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'Tailored corporate silhouette.' },
  Medieval_w:         { id: 'Medieval_w',         name: 'Medieval Female',         file: 'Medieval_w.glb',         cost: 850,  type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'Old-world garb from the ruins.' },
  Soldier_w:          { id: 'Soldier_w',          name: 'Soldier Female',          file: 'Soldier_w.glb',          cost: 850,  type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'Standard-issue combat fatigues.' },
  Punk_w:             { id: 'Punk_w',             name: 'Punk Female',             file: 'Punk_w.glb',             cost: 900,  type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'Studs, spikes and bad attitude.' },
  Swat:               { id: 'Swat',               name: 'SWAT',                    file: 'Swat.glb',               cost: 950,  type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'Breach-ready tactical loadout.' },
  King:               { id: 'King',               name: 'King',                    file: 'King.glb',               cost: 1500, type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'Rule the ghost town in style.' },
  Witch_w:            { id: 'Witch_w',            name: 'Witch Female',            file: 'Witch_w.glb',            cost: 1500, type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'Hexed robes for midnight matches.' },
  Sci_Fi_Character_w: { id: 'Sci_Fi_Character_w', name: 'Sci-Fi Character Female', file: 'Sci_Fi_Character_w.glb', cost: 2500, type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'Neon-lit hard-light exosuit.' },
  Astronaut:          { id: 'Astronaut',          name: 'Astronaut',               file: 'Astronaut.glb',          cost: 3000, type: 'skin', slot: 'equippedSkin', color: null, tracer: null, stats: 'Vacuum-rated flagship cosmetic.' },

  default:       { id: 'default',       name: 'Standard Uniform',   file: 'Casual_Character.glb', cost: 0,    type: 'skin',            slot: 'equippedSkin',    color: null,      tracer: null,      legacy: true, stats: 'The classic Hunter / Prop look.' },
  shadowHunter:  { id: 'shadowHunter',  name: 'Shadow Hunter Skin', file: 'Casual_Character.glb', cost: 500,  type: 'skin',            slot: 'equippedSkin',    color: 0x111111, tracer: null,      legacy: true, stats: 'Pitch-black silhouette for Hunters.' },
  steelProp:     { id: 'steelProp',     name: 'Steel Prop Crate',   file: 'Casual_w.glb',         cost: 500,  type: 'skin',            slot: 'equippedSkin',    color: 0x7f8c8d, tracer: null,      legacy: true, stats: 'Brushed-metal finish for disguised Props.' },

  standardRifle: { id: 'standardRifle', name: 'Militia Carbine',      file: 'militiaCarbine.glb', thumb: '/store/weapons/militiaCarbine.png', cost: 0,    type: 'hunterWeapon',    slot: 'primaryGun',      color: null,      tracer: 0xffe27a, legacy: true, stats: 'Dmg 25 · 5 rds · dependable all-rounder.' },
  shotgun:       { id: 'shotgun',       name: 'Graveyard Pump',     file: 'graveyardPump.glb',  thumb: '/store/weapons/graveyardPump.png',  cost: 700,  type: 'hunterWeapon',    slot: 'primaryGun',      color: null,      tracer: 0xffd08a, legacy: true, stats: 'Dmg 25 · 5 rds · heavy close-range profile.' },
  vulcanRifle:   { id: 'vulcanRifle',   name: 'Hellhound MK-III',   file: 'hellhoundMK3.glb',   thumb: '/store/weapons/hellhoundMK3.png',   cost: 800,  type: 'hunterWeapon',    slot: 'primaryGun',      color: null,      tracer: 0xff8c42, legacy: true, stats: 'Dmg 25 · 5 rds · molten-ember tracer.' },
  longshotMk2:   { id: 'longshotMk2',   name: 'Nightwatch DMR',     file: 'nightwatchDMR.glb',  thumb: '/store/weapons/nightwatchDMR.png',  cost: 1200, type: 'hunterWeapon',    slot: 'primaryGun',      color: null,      tracer: 0x9fd8ff, legacy: true, stats: 'Dmg 25 · 5 rds · cold-blue tracer.' },

  sidearmPistol: { id: 'sidearmPistol', name: 'Watchman 9mm',       file: 'watchman9mm.glb',    thumb: '/store/weapons/watchman9mm.png',    cost: 0,    type: 'hunterWeapon',    slot: 'secondaryGun',    color: null,      tracer: 0xffe27a, legacy: true, stats: 'Dmg 12.5 · 12 rds · fast and reliable.' },
  revolver:      { id: 'revolver',      name: 'Outlaw Six-Shooter', file: 'outlawRevolver.glb', thumb: '/store/weapons/outlawRevolver.png', cost: 700,  type: 'hunterWeapon',    slot: 'secondaryGun',    color: null,      tracer: 0xffc27a, legacy: true, stats: 'Dmg 12.5 · 12 rds · hard-hitting hand cannon.' },
  viperSMG:      { id: 'viperSMG',      name: 'Cryptkeeper Auto',   file: 'cryptkeeperAuto.glb', thumb: '/store/weapons/cryptkeeperAuto.png', cost: 600,  type: 'hunterWeapon',    slot: 'secondaryGun',    color: null,      tracer: 0xa2ff9f, legacy: true, stats: 'Dmg 12.5 · 12 rds · toxic-green tracer.' },

  fieldBlade:    { id: 'fieldBlade',    name: 'Field Blade',        file: 'fieldBlade.glb',     thumb: '/store/weapons/fieldBlade.png',     cost: 0,    type: 'propWeapon',      slot: 'primaryKnife',    color: null,      tracer: null,      stats: 'Trusted close-range melee blade.' },
  carbonCleaver: { id: 'carbonCleaver', name: 'Cursed Cleaver',     file: 'cursedCleaver.glb',  thumb: '/store/weapons/cursedCleaver.png',  cost: 400,  type: 'propWeapon',      slot: 'primaryKnife',    color: null,      tracer: null,      legacy: true, stats: 'Featherweight carbon melee cleaver.' },
  throwingKnife: { id: 'throwingKnife', name: 'Throwing Knife',     file: 'Arrow.glb',          thumb: '/store/weapons/Arrow.png',          cost: 0,    type: 'propWeapon',      slot: 'secondaryKnife',  color: null,      tracer: 0x9fd8ff, legacy: true, stats: 'Balanced Prop throwing knife.' },
  phantomDagger: { id: 'phantomDagger', name: 'Bloodfang Dagger',   file: 'bloodfangDagger.glb', thumb: '/store/weapons/bloodfangDagger.png', cost: 650,  type: 'propWeapon',      slot: 'secondaryKnife',  color: null,      tracer: 0xd8a2ff, legacy: true, stats: 'Haunting violet throw trail.' }
};

function formatWeaponDisplayName(rawId) {
  if (!rawId || typeof rawId !== 'string') return '';
  let clean = rawId.replace(/^.*[\\\/]/, '').replace(/\.glb$/i, '');
  if (clean.toLowerCase().startsWith('l.')) {
    clean = clean.slice(2);
  }
  const key = clean.toLowerCase();
  const nameMap = {
    // Hunter Weapons
    'rustbolt308': 'Rustbolt .308',
    'nightwatchdmr': 'Nightwatch DMR',
    'wraithlongshot': 'Wraith Longshot',
    'hollowpointmk4': 'Hollow Point MK-IV',
    'reaperseye': "Reaper's Eye",
    'militiacarbine': 'Militia Carbine',
    'blackoutar': 'Blackout AR',
    'hellhoundmk3': 'Hellhound MK-III',
    'duskbreakerar': 'Duskbreaker AR',
    'alleyvipersmg': 'Alley Viper SMG',
    'submachinegun': 'Alley Viper SMG',
    'submachine gun': 'Alley Viper SMG',
    'pulseshredderx9': 'Pulse Shredder X9',
    'watchman9mm': 'Watchman 9mm',
    'shadow45': 'Shadow .45',
    'nightshadepistol': 'Nightshade Tactical',
    'cryptkeeperauto': 'Cryptkeeper Auto',
    'outlawrevolver': 'Outlaw Six-Shooter',
    'ironjudge44': 'Iron Judge .44',
    'palerider': 'Pale Rider',
    'graveyardpump': 'Graveyard Pump',
    'alleysweeper': 'Alley Sweeper',
    'breacher12g': 'Breacher 12G',
    'widowmaker': 'Widowmaker',
    'whisperingrecurve': 'Whispering Recurve',
    'silentstalker': 'Silent Stalker',
    'ammopistol': 'Ammo Pistol',
    'ammoshotgun': 'Ammo Shotgun',
    'ammosniper': 'Ammo Sniper',
    'arrow': 'Arrow',
    'quiver': 'Quiver',

    // Prop Weapons
    'rustyshiv': 'Rusty Shiv',
    'fieldblade': 'Field Blade',
    'shadowfang': 'Shadow Fang',
    'cursedcleaver': 'Cursed Cleaver',
    'timberripper': 'Timber Ripper',
    'skullcracker': 'Skullcracker',
    'slaughterhousecleaver': 'Slaughterhouse Cleaver',
    'ironpry': 'Iron Pry',
    'bloodfangdagger': 'Bloodfang Dagger',
    'trackersedge': "Tracker's Edge",
    'ghostblade': 'Ghostblade',
    'marshcarver': 'Marsh Carver',
    'grimharvester': 'Grim Harvester',
    'bonecrusher': 'Bonecrusher',
    'rustyjaw': 'Rusty Jaw',
    'carboncleaver': 'Carbon Cleaver',
    'throwingknife': 'Throwing Knife',
    'phantomdagger': 'Phantom Dagger',

    // Legendary Weapons
    'ionstriker': 'Ion Striker',
    'vanguardpulsear': 'Vanguard Pulse AR',
    'spectrexcarbine': 'Spectre-X Carbine',
    'hyperionmk2': 'Hyperion MK-II',
    'eclipserifle': 'Eclipse Rifle',
    'plasmamortar': 'Plasma Mortar',
    'novafrag': 'Nova Frag',
    'arcsidearm': 'Arc Sidearm',
    'nova7blaster': 'Nova-7 Blaster',
    'volt9auto': 'Volt-9 Auto',
    'photonripper': 'Photon Ripper',
    'voidlance': 'Void Lance',
    'railghostx1': 'Railghost X1'
  };

  if (nameMap[key]) return nameMap[key];

  let formatted = clean
    .replace(/[-_]+/g, ' ')
    .replace(/([a-z])([A-Z0-9])/g, '$1 $2')
    .replace(/([0-9])([a-zA-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim();

  return formatted
    .split(/\s+/)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

function getItemDisplayName(item) {
  if (!item) return '';
  if (typeof item === 'string') {
    return formatWeaponDisplayName(item) || item;
  }
  if (item.type !== 'skin') {
    return formatWeaponDisplayName(item.id || item.file) || item.name || '';
  }
  return item.name || '';
}

function isLegendaryWeapon(itemOrId) {
  if (!itemOrId) return false;
  if (typeof itemOrId === 'string') {
    return itemOrId.toLowerCase().startsWith('l.') || itemOrId.toLowerCase().includes('legendary');
  }
  return !!(itemOrId.isLegendary || (itemOrId.id && itemOrId.id.toLowerCase().startsWith('l.')) || (itemOrId.file && itemOrId.file.toLowerCase().startsWith('l.')));
}

function isPropWeapon(itemOrId) {
  if (!itemOrId) return false;
  if (isLegendaryWeapon(itemOrId)) return false;
  if (typeof itemOrId === 'object') {
    if (itemOrId.type === 'skin') return false;
    if (itemOrId.type === 'propWeapon') return true;
    if (itemOrId.type === 'hunterWeapon') return false;
  }
  const id = typeof itemOrId === 'string' ? itemOrId : (itemOrId.id || itemOrId.file || '');
  const lower = id.replace(/\.glb$/i, '').toLowerCase();

  const propSet = new Set([
    'rustyshiv', 'fieldblade', 'shadowfang', 'cursedcleaver',
    'timberripper', 'skullcracker', 'slaughterhousecleaver', 'ironpry',
    'bloodfangdagger', 'trackersedge', 'ghostblade', 'marshcarver',
    'grimharvester', 'bonecrusher', 'rustyjaw', 'carboncleaver',
    'phantomdagger'
  ]);
  if (propSet.has(lower)) return true;

  const propKeywords = [
    'knife', 'dagger', 'cleaver', 'shiv', 'katana', 'machete', 'axe',
    'bat', 'crowbar', 'sickle', 'hammer', 'wrench', 'blade', 'jaw',
    'crusher', 'pry', 'harvester', 'cracker', 'ripper', 'fang', 'carver'
  ];
  return propKeywords.some(kw => lower.includes(kw));
}

function isHunterWeapon(itemOrId) {
  if (!itemOrId) return false;
  if (isLegendaryWeapon(itemOrId)) return false;
  if (typeof itemOrId === 'object' && itemOrId.type === 'skin') return false;
  if (typeof itemOrId === 'object' && itemOrId.type === 'hunterWeapon') return true;
  if (typeof itemOrId === 'object' && itemOrId.type === 'propWeapon') return false;
  return !isPropWeapon(itemOrId);
}

// Weapons Store Catalog: 53 weapons scanned from public/Skins/Weapons/ and public/store/weapons/
// Non-legendary weapons are cleanly separated by role into Hunter Weapons vs. Prop Weapons.
// All 'l.' prefixed Sci-Fi weapons are grouped into Legendary Weapons.
const WEAPON_REGISTRY = [
  // — Legendary Weapons (Gold/Legendary section, stripped display names, higher pricing) —
  { id: 'l.arcSidearm', name: 'Arc Sidearm', file: 'l.arcSidearm.glb', cost: 2200, type: 'hunterWeapon', slot: 'secondaryGun', tracer: 0xffd700, isLegendary: true, stats: 'Legendary plasma sidearm emitting high-voltage arcs.' },
  { id: 'l.eclipseRifle', name: 'Eclipse Rifle', file: 'l.eclipseRifle.glb', cost: 2500, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xffd700, isLegendary: true, stats: 'Legendary precision assault rifle forged in darkness.' },
  { id: 'l.hyperionMK2', name: 'Hyperion MK-II', file: 'l.hyperionMK2.glb', cost: 2800, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xffd700, isLegendary: true, stats: 'Legendary heavy combat platform with hyper-accelerated fire.' },
  { id: 'l.ionStriker', name: 'Ion Striker', file: 'l.ionStriker.glb', cost: 2600, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0x66ccff, isLegendary: true, stats: 'Legendary ionized beam weapon with lethal stopping power.' },
  { id: 'l.nova7Blaster', name: 'Nova-7 Blaster', file: 'l.nova7Blaster.glb', cost: 2700, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xff6600, isLegendary: true, stats: 'Legendary solar-energy blaster with devastating burst output.' },
  { id: 'l.photonRipper', name: 'Photon Ripper', file: 'l.photonRipper.glb', cost: 2500, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xffd700, isLegendary: true, stats: 'Legendary high-frequency photon blade that cleaves cleanly.' },
  { id: 'l.railghostX1', name: 'Railghost X1', file: 'l.railghostX1.glb', cost: 3000, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0x00ffff, isLegendary: true, stats: 'Legendary flagship railgun designed for ethereal target elimination.' },
  { id: 'l.spectreXCarbine', name: 'Spectre-X Carbine', file: 'l.spectreXCarbine.glb', cost: 2500, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xffd700, isLegendary: true, stats: 'Legendary lightweight carbine optimized for ghost hunters.' },
  { id: 'l.vanguardPulseAR', name: 'Vanguard Pulse AR', file: 'l.vanguardPulseAR.glb', cost: 2750, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xffd700, isLegendary: true, stats: 'Legendary pulse assault rifle with automated cadence control.' },
  { id: 'l.voidLance', name: 'Void Lance', file: 'l.voidLance.glb', cost: 2600, type: 'hunterWeapon', slot: 'secondaryGun', tracer: 0xcc66ff, isLegendary: true, stats: 'Legendary spectral projectile infused with dark void energy.' },
  { id: 'l.volt9Auto', name: 'Volt-9 Auto', file: 'l.volt9Auto.glb', cost: 2400, type: 'hunterWeapon', slot: 'secondaryGun', tracer: 0xffd700, isLegendary: true, stats: 'Legendary full-auto machine pistol delivering rapid electrostatic rounds.' },

  // — Hunter Weapons (ranged firearms + bows/crossbows) —
  { id: 'alleySweeper', name: 'Alley Sweeper', file: 'alleySweeper.glb', cost: 800, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xffe27a, stats: 'Close-quarters street sweeper with formidable spread.' },
  { id: 'ammopistol', name: 'Ammo Pistol', file: 'ammopistol.glb', cost: 500, type: 'hunterWeapon', slot: 'secondaryGun', tracer: 0xffc27a, stats: 'Reliable service pistol with high-capacity magazines.' },
  { id: 'ammoshotgun', name: 'Ammo Shotgun', file: 'ammoshotgun.glb', cost: 700, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xffd08a, stats: 'Heavy tactical pump-action shotgun for breach operations.' },
  { id: 'ammosniper', name: 'Ammo Sniper', file: 'ammosniper.glb', cost: 950, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0x9fd8ff, stats: 'Bolt-action precision sniper rifle with long-range scope.' },
  { id: 'Arrow', name: 'Arrow', file: 'Arrow.glb', cost: 500, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0x9fd8ff, stats: 'Steel-tipped silent hunting arrow.' },
  { id: 'blackoutAR', name: 'Blackout AR', file: 'blackoutAR.glb', cost: 850, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xffe27a, stats: 'Suppressed black-ops assault rifle for covert missions.' },
  { id: 'breacher12G', name: 'Breacher 12G', file: 'breacher12G.glb', cost: 800, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xffd08a, stats: '12-gauge close-quarters combat shotgun.' },
  { id: 'cryptkeeperAuto', name: 'Cryptkeeper Auto', file: 'cryptkeeperAuto.glb', cost: 900, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xffe27a, stats: 'Fully automatic carbine from the forgotten catacombs.' },
  { id: 'duskbreakerAR', name: 'Duskbreaker AR', file: 'duskbreakerAR.glb', cost: 850, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xff8c42, stats: 'Thermal-treated assault rifle that pierces through gloom.' },
  { id: 'graveyardPump', name: 'Graveyard Pump', file: 'graveyardPump.glb', cost: 750, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xffd08a, stats: 'Weathered shotgun salvaged from the churchyard.' },
  { id: 'hellhoundMK3', name: 'Hellhound MK-III', file: 'hellhoundMK3.glb', cost: 950, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xff8c42, stats: 'Aggressive rapid-fire assault rifle with fiery muzzle brake.' },
  { id: 'hollowPointMK4', name: 'Hollow Point MK-IV', file: 'hollowPointMK4.glb', cost: 900, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xffe27a, stats: 'Chambered for expanding rounds with severe impact shock.' },
  { id: 'ironJudge44', name: 'Iron Judge .44', file: 'ironJudge44.glb', cost: 750, type: 'hunterWeapon', slot: 'secondaryGun', tracer: 0xffc27a, stats: 'Heavy .44 magnum revolver dispensing absolute justice.' },
  { id: 'militiaCarbine', name: 'Militia Carbine', file: 'militiaCarbine.glb', cost: 800, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xffe27a, stats: 'Rugged semi-auto carbine favored by resistance fighters.' },
  { id: 'nightshadePistol', name: 'Nightshade Tactical', file: 'nightshadePistol.glb', cost: 650, type: 'hunterWeapon', slot: 'secondaryGun', tracer: 0xffc27a, stats: 'Sleek tactical pistol with toxic nightshade aesthetics.' },
  { id: 'nightwatchDMR', name: 'Nightwatch DMR', file: 'nightwatchDMR.glb', cost: 900, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0x9fd8ff, stats: 'Designated marksman rifle with rapid follow-up shot capability.' },
  { id: 'outlawRevolver', name: 'Outlaw Six-Shooter', file: 'outlawRevolver.glb', cost: 700, type: 'hunterWeapon', slot: 'secondaryGun', tracer: 0xffc27a, stats: 'Classic 6-shooter with hair-trigger hammer cocking.' },
  { id: 'paleRider', name: 'Pale Rider', file: 'paleRider.glb', cost: 800, type: 'hunterWeapon', slot: 'secondaryGun', tracer: 0xffc27a, stats: 'Silver-plated hand cannon with ivory grips.' },
  { id: 'Quiver', name: 'Quiver', file: 'Quiver.glb', cost: 600, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0x9fd8ff, stats: 'Reinforced leather quiver holding specialized projectile darts.' },
  { id: 'reapersEye', name: "Reaper's Eye", file: 'reapersEye.glb', cost: 1000, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xff8c42, stats: 'Long-range marksman rifle with eerie infrared scope.' },
  { id: 'rustbolt308', name: 'Rustbolt .308', file: 'rustbolt308.glb', cost: 850, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0xffe27a, stats: 'Heavy .308 calibre hunting rifle with oxidized patina.' },
  { id: 'shadow45', name: 'Shadow .45', file: 'shadow45.glb', cost: 600, type: 'hunterWeapon', slot: 'secondaryGun', tracer: 0xffc27a, stats: 'Matte-black .45 caliber semi-automatic sidearm.' },
  { id: 'silentStalker', name: 'Silent Stalker', file: 'silentStalker.glb', cost: 750, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0x9fd8ff, stats: 'Aerodynamic silent crossbow tuned for complete silence.' },
  { id: 'watchman9mm', name: 'Watchman 9mm', file: 'watchman9mm.glb', cost: 550, type: 'hunterWeapon', slot: 'secondaryGun', tracer: 0xffc27a, stats: 'Standard security issue 9mm sidearm with crisp trigger pull.' },
  { id: 'whisperingRecurve', name: 'Whispering Recurve', file: 'whisperingRecurve.glb', cost: 800, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0x9fd8ff, stats: 'Composite recurve bow delivering silent lethal shafts.' },
  { id: 'widowmaker', name: 'Widowmaker', file: 'widowmaker.glb', cost: 950, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0x9fd8ff, stats: 'High-caliber sniper rifle that leaves mourning in its wake.' },
  { id: 'wraithLongshot', name: 'Wraith Longshot', file: 'wraithLongshot.glb', cost: 1100, type: 'hunterWeapon', slot: 'primaryGun', tracer: 0x9fd8ff, stats: 'Mastercrafted anti-materiel rifle with bone-chilling muzzle velocity.' },

  // — Prop Weapons (melee & knives only) —
  { id: 'bloodfangDagger', name: 'Bloodfang Dagger', file: 'bloodfangDagger.glb', cost: 600, type: 'propWeapon', slot: 'primaryKnife', tracer: null, stats: 'Curved serrated blade designed for swift silent takedowns.' },
  { id: 'bonecrusher', name: 'Bonecrusher', file: 'bonecrusher.glb', cost: 750, type: 'propWeapon', slot: 'primaryKnife', tracer: null, stats: 'Brutal bludgeoning weapon with devastating impact.' },
  { id: 'cursedCleaver', name: 'Cursed Cleaver', file: 'cursedCleaver.glb', cost: 700, type: 'propWeapon', slot: 'primaryKnife', tracer: null, stats: 'Heavy butcher cleaver whispering with ancient curses.' },
  { id: 'fieldBlade', name: 'Field Blade', file: 'fieldBlade.glb', cost: 0, type: 'propWeapon', slot: 'primaryKnife', tracer: null, stats: 'Trusted close-range melee blade.' },
  { id: 'ghostblade', name: 'Ghostblade', file: 'ghostblade.glb', cost: 850, type: 'propWeapon', slot: 'primaryKnife', tracer: null, stats: 'Semi-translucent blade that cuts without sound.' },
  { id: 'grimHarvester', name: 'Grim Harvester', file: 'grimHarvester.glb', cost: 950, type: 'propWeapon', slot: 'primaryKnife', tracer: null, stats: 'Razor-sharp scythe blade reminiscent of death himself.' },
  { id: 'ironPry', name: 'Iron Pry', file: 'ironPry.glb', cost: 450, type: 'propWeapon', slot: 'primaryKnife', tracer: null, stats: 'Hardened iron prybar for cracking doors and skulls.' },
  { id: 'marshCarver', name: 'Marsh Carver', file: 'marshCarver.glb', cost: 650, type: 'propWeapon', slot: 'primaryKnife', tracer: null, stats: 'Rust-resistant survival knife from the stagnant swamplands.' },
  { id: 'rustyJaw', name: 'Rusty Jaw', file: 'rustyJaw.glb', cost: 500, type: 'propWeapon', slot: 'primaryKnife', tracer: null, stats: 'Serrated iron jaws re-forged into a savage melee blade.' },
  { id: 'rustyShiv', name: 'Rusty Shiv', file: 'rustyShiv.glb', cost: 400, type: 'propWeapon', slot: 'primaryKnife', tracer: null, stats: 'Crude improvised blade with tetanus-inducing tip.' },
  { id: 'shadowFang', name: 'Shadow Fang', file: 'shadowFang.glb', cost: 800, type: 'propWeapon', slot: 'primaryKnife', tracer: null, stats: 'Obsidian dagger shaped like a predatory serpent tooth.' },
  { id: 'skullcracker', name: 'Skullcracker', file: 'skullcracker.glb', cost: 750, type: 'propWeapon', slot: 'primaryKnife', tracer: null, stats: 'Heavy spiked trench club delivering skull-shattering blows.' },
  { id: 'slaughterhouseCleaver', name: 'Slaughterhouse Cleaver', file: 'slaughterhouseCleaver.glb', cost: 850, type: 'propWeapon', slot: 'primaryKnife', tracer: null, stats: 'Massive iron cleaver with broad cutting surface.' },
  { id: 'timberRipper', name: 'Timber Ripper', file: 'timberRipper.glb', cost: 700, type: 'propWeapon', slot: 'primaryKnife', tracer: null, stats: 'Heavy woodsman axe with aggressive ripping teeth.' },
  { id: 'trackersEdge', name: "Tracker's Edge", file: 'trackersEdge.glb', cost: 650, type: 'propWeapon', slot: 'primaryKnife', tracer: null, stats: 'Finely honed Bowie knife for tracking prey across ruins.' }
];

WEAPON_REGISTRY.forEach((weapon) => {
  const isLeg = isLegendaryWeapon(weapon.id);
  const displayName = formatWeaponDisplayName(weapon.id || weapon.file) || weapon.name;
  STORE_CATALOG[weapon.id] = Object.assign({
    color: null,
    tracer: 0xffe27a,
    isLegendary: isLeg
  }, weapon, { name: displayName });
});

const MALE_STARTER_ID = 'Casual_Character';
const FEMALE_STARTER_ID = 'Casual_w';
const STARTER_SKIN_IDS = [MALE_STARTER_ID, FEMALE_STARTER_ID];
const STARTER_BY_GENDER = {
  male:   { id: MALE_STARTER_ID,  file: 'Casual_Character.glb', label: 'Male' },
  female: { id: FEMALE_STARTER_ID, file: 'Casual_w.glb',         label: 'Female' }
};
const LS_STARTER_GENDER = 'prophunt.starterGender';
const LS_STARTER_MODEL  = 'prophunt.starterModel';
const LS_STARTER_SKIN   = 'prophunt.starterSkinId';
const LS_GENDER_LOCKED  = 'prophunt.genderLocked';

const SHOP_SKIN_ORDER = [
  'Beach_Character', 'Casual_w2', 'Farmer', 'Hoodie_Character', 'Worker', 'Worker_w',
  'Adventurer', 'Business_Man', 'Adventurer_w', 'Punk', 'Suit_w', 'Medieval_w',
  'Soldier_w', 'Punk_w', 'Swat', 'King', 'Witch_w', 'Sci_Fi_Character_w', 'Astronaut'
];

const LS_EQUIPPED_SKIN = 'prophunt.equippedSkin';

function cleanSkinId(rawId) {
  if (!rawId || typeof rawId !== 'string') return null;
  let s = rawId.trim().split('?')[0].split('#')[0];
  const parts = s.split(/[\/\\]/);
  s = parts[parts.length - 1];
  return s.replace(/\.glb$/i, '').trim();
}

function cleanItemId(rawId) {
  if (!rawId) return null;
  if (typeof rawId === 'object') {
    rawId = rawId.itemId || rawId.id || rawId.weaponId || rawId.skinId || rawId.item || rawId.file || rawId.name || rawId.model || null;
  }
  if (!rawId || typeof rawId !== 'string') return null;
  let s = rawId.trim().split('?')[0].split('#')[0];
  const parts = s.split(/[\/\\]/);
  s = parts[parts.length - 1];
  return s.replace(/\.(glb|png|jpg|jpeg|webp)$/i, '').trim();
}
window.cleanItemId = cleanItemId;

function readStoredStarter() {
  let gender = null, skinId = null, locked = false;
  try {
    gender = localStorage.getItem(LS_STARTER_GENDER);
    skinId = localStorage.getItem(LS_STARTER_SKIN);
    locked = localStorage.getItem(LS_GENDER_LOCKED) === 'true';
    if (!skinId) {
      const model = localStorage.getItem(LS_STARTER_MODEL);
      if (model === 'Casual_w.glb') skinId = FEMALE_STARTER_ID;
      else if (model === 'Casual_Character.glb') skinId = MALE_STARTER_ID;
    }
  } catch (err) {}
  if (gender !== 'male' && gender !== 'female') gender = null;
  if (!gender && skinId) gender = skinId === FEMALE_STARTER_ID ? 'female' : 'male';
  if (gender && !skinId) skinId = STARTER_BY_GENDER[gender] ? STARTER_BY_GENDER[gender].id : null;
  if (skinId && !STARTER_SKIN_IDS.includes(skinId)) skinId = null;
  if (gender || skinId) locked = true;
  return { gender, skinId, locked };
}

function readSavedEquippedSkin() {
  if (!isRegistered && !isAuthPending) return null; // Guest MUST NOT load cached store skins from localStorage
  try {
    const saved = localStorage.getItem(LS_EQUIPPED_SKIN);
    const clean = cleanSkinId(saved);
    if (clean && STORE_CATALOG[clean] && STORE_CATALOG[clean].type === 'skin') {
      return clean;
    }
  } catch (e) {}
  return null;
}

function persistEquippedSkin(skinId) {
  if (!skinId) return;
  const clean = cleanSkinId(skinId) || skinId;
  if (!STORE_CATALOG[clean] || STORE_CATALOG[clean].type !== 'skin') return;
  if (!isRegistered && !isAuthPending && !STARTER_SKIN_IDS.includes(clean)) return; // Never equip store skins for guests
  myEquippedSkin = clean;
  myLoadout.equippedSkin = clean;
  window.__myEquippedSkin = clean;
  if (isRegistered || isAuthPending) {
    try {
      localStorage.setItem(LS_EQUIPPED_SKIN, clean);
      localStorage.setItem('prophunt.starterSkinId', clean);
    } catch (e) {}
  }
}

const LOADOUT_SLOTS = ['equippedSkin', 'primaryGun', 'secondaryGun', 'primaryKnife', 'secondaryKnife'];
const DEFAULT_LOADOUT = {
  equippedSkin: MALE_STARTER_ID,
  primaryGun: 'standardRifle',
  secondaryGun: 'sidearmPistol',
  primaryKnife: 'fieldBlade',
  secondaryKnife: 'throwingKnife'
};
const FREE_WEAPON_IDS = [
  'standardRifle',
  'militiaCarbine',
  'sidearmPistol',
  'watchman9mm',
  'fieldBlade',
  'throwingKnife',
  'Arrow'
];
const DEFAULT_INVENTORY = FREE_WEAPON_IDS.slice();

function guaranteedStarterSkinId() {
  if (starterGender === 'female' || chosenStarterSkinId === FEMALE_STARTER_ID) return FEMALE_STARTER_ID;
  if (STARTER_SKIN_IDS.includes(chosenStarterSkinId)) return chosenStarterSkinId;
  const stored = readStoredStarter();
  if (stored && stored.skinId) return stored.skinId;
  return MALE_STARTER_ID;
}
function defaultEquippedSkinId() {
  if (isRegistered || isAuthPending) {
    const saved = readSavedEquippedSkin();
    if (saved && STORE_CATALOG[saved]) return saved;
  }
  return guaranteedStarterSkinId();
}

const STORE_CATEGORIES = [
  { type: 'skin',           slot: 'equippedSkin',   label: 'Player Skins' },
  { type: 'hunterWeapon',                           label: 'Hunter Weapons' },
  { type: 'propWeapon',                             label: 'Prop Weapons' }
];

let STORE_ITEM_IDS = Object.keys(STORE_CATALOG);
function getStoreItemIds() {
  return Object.keys(STORE_CATALOG);
}

const DEFAULT_EQUIPPED_LOADOUT = {
  hunter: {
    primary: 'standardRifle',
    secondary: 'sidearmPistol'
  },
  prop: {
    primary: 'fieldBlade',
    secondary: 'throwingKnife'
  }
};

function cloneEquippedLoadout(source) {
  const propPrim = (source && source.prop && source.prop.primary) || DEFAULT_EQUIPPED_LOADOUT.prop.primary;
  const propSec = (source && source.prop && source.prop.secondary) || DEFAULT_EQUIPPED_LOADOUT.prop.secondary;
  return {
    hunter: {
      primary: (source && source.hunter && source.hunter.primary) || DEFAULT_EQUIPPED_LOADOUT.hunter.primary,
      secondary: (source && source.hunter && source.hunter.secondary) || DEFAULT_EQUIPPED_LOADOUT.hunter.secondary
    },
    prop: {
      primary: isLegendaryWeapon(propPrim) ? DEFAULT_EQUIPPED_LOADOUT.prop.primary : propPrim,
      secondary: isLegendaryWeapon(propSec) ? DEFAULT_EQUIPPED_LOADOUT.prop.secondary : propSec
    }
  };
}

const LS_EQUIPPED_LOADOUT = 'prophunt.equippedLoadout';

let myEquippedLoadout = cloneEquippedLoadout(DEFAULT_EQUIPPED_LOADOUT);
try {
  const savedLoadout = localStorage.getItem(LS_EQUIPPED_LOADOUT);
  if (savedLoadout) {
    const parsed = JSON.parse(savedLoadout);
    if (parsed && parsed.hunter && parsed.prop) {
      myEquippedLoadout = cloneEquippedLoadout(parsed);
    }
  }
} catch (e) {}

let activeTargetLoadout = { role: 'hunter', slot: 'primary' };

function isEquippedInSlot(role, slot, itemId) {
  if (!myEquippedLoadout || !myEquippedLoadout[role] || !itemId) return false;
  const equippedId = myEquippedLoadout[role][slot];
  if (!equippedId) return false;
  if (equippedId === itemId) return true;
  const cleanTarget = cleanItemId(itemId) || itemId;
  const cleanEquipped = cleanItemId(equippedId) || equippedId;
  if (cleanTarget === cleanEquipped) return true;
  const itemA = STORE_CATALOG[itemId] || STORE_CATALOG[cleanTarget];
  const itemB = STORE_CATALOG[equippedId] || STORE_CATALOG[cleanEquipped];
  if (itemA && itemB && itemA.file && itemB.file && itemA.file.toLowerCase() === itemB.file.toLowerCase()) {
    return true;
  }
  return false;
}

const LOADOUT_SLOT_UI = [
  { slot: 'primaryGun',     type: 'primaryGun',     keyLabel: 'KEY 1', label: 'Primary Weapon' },
  { slot: 'secondaryGun',   type: 'secondaryGun',   keyLabel: 'KEY 2', label: 'Secondary Weapon' },
  { slot: 'primaryKnife',   type: 'primaryKnife',   keyLabel: 'MELEE', label: 'Primary Knife' },
  { slot: 'secondaryKnife', type: 'secondaryKnife', keyLabel: 'THROW',  label: 'Secondary Knife' }
];

const STORE_SWATCH_CLASS = {
  default: 'sw-skin-default', shadowHunter: 'shadow', steelProp: 'steel',
  standardRifle: 'sw-gun-standard', shotgun: 'sw-gun-shotgun', vulcanRifle: 'sw-gun-vulcan',
  longshotMk2: 'sw-gun-longshot', sidearmPistol: 'sw-gun-sidearm', revolver: 'sw-gun-revolver',
  viperSMG: 'sw-gun-viper', fieldBlade: 'sw-knife-field', carbonCleaver: 'sw-knife-carbon',
  throwingKnife: 'sw-knife-throwing', phantomDagger: 'sw-knife-phantom'
};

const PREVIEW_LOADOUT_SLOTS = [
  { id: 'skin', label: 'Skin', role: null, subSlot: null, legacySlot: 'equippedSkin' },
  { id: 'hunterPrimary', label: 'H.W: Primary', role: 'hunter', subSlot: 'primary', legacySlot: 'primaryGun' },
  { id: 'hunterSecondary', label: 'H.W: Secondary', role: 'hunter', subSlot: 'secondary', legacySlot: 'secondaryGun' },
  { id: 'propPrimary', label: 'P.W: Primary', role: 'prop', subSlot: 'primary', legacySlot: 'primaryKnife' },
  { id: 'propSecondary', label: 'P.W: Secondary', role: 'prop', subSlot: 'secondary', legacySlot: 'secondaryKnife' }
];

const STORE_TAB_COPY = {
  shop: 'Spend coins from eliminations and survival. Purchases are saved to your account.',
  inventory: 'Equip owned skins, guns and knives. Your loadout is saved to your account.'
};

const STORE_RARITY_TIERS = [
  { maxCost: 0,    key: 'starter',   label: 'Starter',   theme: 'Base kit issued to every recruit.' },
  { maxCost: 650,  key: 'common',    label: 'Common',    theme: 'Everyday field cosmetic.' },
  { maxCost: 900,  key: 'rare',      label: 'Rare',      theme: 'Limited-run gear, seen rarely in the lobby.' },
  { maxCost: 1500, key: 'epic',      label: 'Epic',      theme: 'Signature collector line with custom flair.' },
  { maxCost: Infinity, key: 'legendary', label: 'Legendary', theme: 'Top-shelf flagship — the store’s crown jewel.' }
];

function storeItemRarity(item) {
  if (item && (item.isLegendary || (typeof item.id === 'string' && item.id.startsWith('l.')))) {
    return { maxCost: Infinity, key: 'legendary', label: 'LEGENDARY', theme: 'Legendary flagship weapon — pinnacle of cursed craftsmanship.' };
  }
  const cost = item && typeof item.cost === 'number' ? item.cost : 0;
  for (const tier of STORE_RARITY_TIERS) {
    if (cost <= tier.maxCost) return tier;
  }
  return STORE_RARITY_TIERS[STORE_RARITY_TIERS.length - 1];
}

let myCoins = 0;
let myInventory = DEFAULT_INVENTORY.slice();
let myLoadout = Object.assign({}, DEFAULT_LOADOUT);
const _initStoredStarter = (typeof readStoredStarter === 'function') ? readStoredStarter() : { gender: null, skinId: null, locked: false };
let starterGender = _initStoredStarter.gender || null;
let chosenStarterSkinId = _initStoredStarter.skinId || (starterGender === 'female' ? FEMALE_STARTER_ID : (starterGender === 'male' ? MALE_STARTER_ID : null));
let hasChosenStarter = !!(_initStoredStarter.gender || _initStoredStarter.skinId);
let isGenderLocked = !!_initStoredStarter.locked;

let myEquippedSkin = chosenStarterSkinId || (starterGender === 'female' ? FEMALE_STARTER_ID : DEFAULT_LOADOUT.equippedSkin);
let isRegistered = false;
let myUsername = _initialSavedAuth ? _initialSavedAuth.username : null;
let myDisplayName = _initialSavedAuth ? _initialSavedAuth.username : ('Guest_' + String(persistentPlayerId).slice(-4));

const mainMenu = document.getElementById('main-menu');
const menuButtonsRoot = document.getElementById('menu-buttons-root');
const menuButtonsZones = document.getElementById('menu-buttons-zones');
const btnZonesBack = document.getElementById('btn-zones-back');
const roomCodeInput = document.getElementById('room-code-input');
const joinErrorEl = document.getElementById('join-error');
const roomCodeDisplay = document.getElementById('room-code-display');
const lobbyRoom = document.getElementById('lobby-room');
const deathScreen = document.getElementById('death-screen');
const hudHint = document.getElementById('hint');
const hudRoleDisplay = document.getElementById('roleDisplay');
const hudLeaderboard = document.getElementById('leaderboard');
const hudHealthBar = document.getElementById('health-bar-container');
const hudHealthFill = document.getElementById('health-fill');
const hudHealthText = document.getElementById('health-text');
const hunterRegenIcon = document.getElementById('hunter-regen-icon');
const propHealIndicator = document.getElementById('prop-heal-indicator');
const propHealStatusText = document.getElementById('prop-heal-status-text');
const healProgressContainer = document.getElementById('heal-progress-container');
const healProgressFill = document.getElementById('heal-progress-fill');
const weaponHud = document.getElementById('weaponHud');
const weaponHudName = document.getElementById('weaponHudName');
const weaponHudAmmo = document.getElementById('weaponHudAmmo');
const weaponHudReload = document.getElementById('weaponHudReload');
const weaponHudKnife = document.getElementById('weaponHudKnife');
const loadingOverlay = document.getElementById('loadingOverlay');
const crosshair = document.getElementById('crosshair');
const lockHint = document.getElementById('lockHint');
const damageFlashEl = document.getElementById('damageFlash');
const matchTimerEl = document.getElementById('matchTimer');
const matchOverOverlay = document.getElementById('matchOverOverlay');
const matchOverTitle = document.getElementById('matchOverTitle');
const matchOverSubtitle = document.getElementById('matchOverSubtitle');
const matchOverCountdown = document.getElementById('matchOverCountdown');
const topCenterHud = document.getElementById('topCenterHud');
const roomCodeBar = document.getElementById('roomCodeBar');
const roomCodeSmallText = document.getElementById('roomCodeSmallText');
const copyRoomCodeBtn = document.getElementById('copy-room-code');
const lobbyPanel = document.getElementById('lobbyPanel');
const lobbyStatus = document.getElementById('lobbyStatus');
const startMatchBtn = document.getElementById('start-match-btn');
const mapInfoEl = document.getElementById('mapInfo');

const lobbyComputerHint = document.getElementById('lobbyComputerHint');
const hostSettingsOverlay = document.getElementById('hostSettingsOverlay');
const settingsZoneSelect = document.getElementById('settingsZoneSelect');
const settingsTimeSelect = document.getElementById('settingsTimeSelect');
const settingsApplyBtn = document.getElementById('settingsApplyBtn');
const settingsCloseBtn = document.getElementById('settingsCloseBtn');
const storeOverlay = document.getElementById('storeOverlay');
const storeCoinBalance = document.getElementById('storeCoinBalance');
const storeStatus = document.getElementById('storeStatus');
const storeCloseBtn = document.getElementById('storeCloseBtn');
const storeTabShop = document.getElementById('storeTab-shop');
const storeTabInventory = document.getElementById('storeTab-inventory');
const storeTabContentShop = document.getElementById('storeTabContent-shop');
const storeTabContentInventory = document.getElementById('storeTabContent-inventory');
const storeTabSubtitle = document.getElementById('storeTabSubtitle');
const shopItemsEl = document.getElementById('shopItems');
const inventoryLoadoutSlotsEl = document.getElementById('inventoryLoadoutSlots');
const inventoryItemsEl = document.getElementById('inventoryItems');
const previewFigure = document.getElementById('previewFigure');
const previewSkinName = document.getElementById('previewSkinName');
const previewLoadout = document.getElementById('previewLoadout');
const characterHoverPreview = document.getElementById('characterHoverPreview');
const chpImage = document.getElementById('chpImage');
const chpFallback = document.getElementById('chpFallback');
const chpTitle = document.getElementById('chpTitle');
const chpRarity = document.getElementById('chpRarity');
const chpTheme = document.getElementById('chpTheme');
const chpCost = document.getElementById('chpCost');
const storePanelEl = storeOverlay ? storeOverlay.querySelector('.store-panel') : null;
let activeStoreTab = 'shop';

// 360-Degree Interactive 3D Preview Modal & Two-Step Buy Confirmation Modal elements
const storePreviewModal = document.getElementById('storePreviewModal');
const preview3dBox = document.getElementById('preview3dBox');
const preview3dTitle = document.getElementById('preview3dTitle');
const preview3dBadge = document.getElementById('preview3dBadge');
const preview3dCloseBtn = document.getElementById('preview3dCloseBtn');
const preview3dCanvasContainer = document.getElementById('preview3dCanvasContainer');
const preview3dLoading = document.getElementById('preview3dLoading');
const preview3dCost = document.getElementById('preview3dCost');
const preview3dStatus = document.getElementById('preview3dStatus');
const preview3dActionBtn = document.getElementById('preview3dActionBtn');

const storeBuyConfirmModal = document.getElementById('storeBuyConfirmModal');
const confirmBuyPrompt = document.getElementById('confirmBuyPrompt');
const confirmItemName = document.getElementById('confirmItemName');
const confirmItemPrice = document.getElementById('confirmItemPrice');
const confirmBuyYesBtn = document.getElementById('confirmBuyYesBtn');
const confirmBuyNoBtn = document.getElementById('confirmBuyNoBtn');

let preview3dRenderer = null;
let preview3dScene = null;
let preview3dCamera = null;
let preview3dPivot = null;
let preview3dAnimId = null;
let active3dPreviewItem = null;
let isPreview3dDragging = false;
let preview3dPointerStart = { x: 0, y: 0 };
let preview3dActive = false;
const previewGltfLoader = new GLTFLoader();
const authOverlay = document.getElementById('authOverlay');
const authUsername = document.getElementById('authUsername');
const authPassword = document.getElementById('authPassword');
const authError = document.getElementById('authError');
const authRegisterBtn = document.getElementById('authRegisterBtn');
const authLoginBtn = document.getElementById('authLoginBtn');
const authCloseBtn = document.getElementById('authCloseBtn');
const authGuestBtn = document.getElementById('authGuestBtn');
const authModalLogoutBtn = document.getElementById('authModalLogoutBtn');
const authModalTitle = document.getElementById('authModalTitle');
const authModalSubtitle = document.getElementById('authModalSubtitle');
const authInputGroup = document.getElementById('authInputGroup');
const authActionBtns = document.getElementById('authActionBtns');
const btnAuth = document.getElementById('btn-auth');
const btnLogout = document.getElementById('btn-logout');
const menuAccountLabel = document.getElementById('menuAccountLabel');

const starterOverlay = document.getElementById('starterOverlay');
const starterConfirmBtn = document.getElementById('starterConfirmBtn');
const starterStatus = document.getElementById('starterStatus');
const starterRadios = Array.prototype.slice.call(document.querySelectorAll('input[name="starter-gender"]'));
const btnCharacter = document.getElementById('btn-character');

const minimapCanvas = document.getElementById('minimapCanvas');
const minimapCtx = minimapCanvas ? minimapCanvas.getContext('2d') : null;
const MINIMAP_RANGE = 700;

let radarContacts = {};

// ===========================
// Three.js Setup
// ===========================
let scene, camera, renderer, controls;
let floorMesh;
let ambientLight, directionalLight, hemisphereLight;
let sunTarget;
let mapGroup, propGroup, playerGroup, tracerGroup;
let gridHelper;

let audioListener = null;
let fountainAudioBuffer = null;
let fountainAudioReady = false;
const fountains = []; // populated automatically when oldCityCenterMap.glb loads

// --- Footstep audio settings ---
let footstepSound = null;
let footstepAudioReady = false;
let footstepTimer = 0;
const FOOTSTEP_INTERVAL = 0.4; // Time interval between footstep sounds

// --- Concrete path footstep audio settings ---
// Surface-aware footsteps: when the player walks on any block whose name
// contains "Path_Straight", the concrete footstep plays instead of the default one.
let concreteFootstepSound = null;
let concreteAudioReady = false;
let isOnConcretePath = false;

// --- Jump-landing audio settings ---
let landingSound = null;
let landingAudioReady = false;
let wasInAir = false; // Tracks if the player was previously airborne

// --- Gunshot audio settings ---
let gunshotSound = null;
let gunshotAudioReady = false;

// --- Monster screech audio settings (skeleton aggro / rest) ---
let screechRunSound = null;
let screechRunReady = false;
let screechRestSound = null;
let screechRestReady = false;
let skeletonWasChasing = false; // Tracks state transitions

// ============================================================================
// BACKGROUND MUSIC CONTROLLER & AUDIO GENERATOR (Main Menu & Creepy Lobby)
// ============================================================================

function getAudioContext() {
  if (window.__gameAudioListener && window.__gameAudioListener.context) {
    return window.__gameAudioListener.context;
  }
  if (audioListener && audioListener.context) {
    return audioListener.context;
  }
  if (!window.__lobbyAudioCtx || window.__lobbyAudioCtx.state === 'closed') {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      window.__lobbyAudioCtx = new AudioCtx();
    }
  }
  return window.__lobbyAudioCtx;
}

// ----------------------------------------------------------------------------
// 1. Main Menu Background Music (Plays existing Settings music track)
// ----------------------------------------------------------------------------
const MainMenuAudio = {
  element: null,
  targetVolume: 0.7,
  fadeInterval: null,
  isPlaying: false,
  isFadingOut: false,

  getElement() {
    if (!this.element) {
      this.element = document.getElementById('mainMenuMusicTrack');
      if (!this.element) {
        this.element = document.createElement('video');
        this.element.id = 'mainMenuMusicTrack';
        this.element.className = 'bg-music-track';
        this.element.loop = true;
        this.element.playsInline = true;
        this.element.setAttribute('playsinline', '');
        this.element.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0.001;pointer-events:none;top:-100px;left:-100px;';
        
        const s1 = document.createElement('source');
        s1.src = 'public/settings-bg.mp4';
        s1.type = 'video/mp4';
        const s2 = document.createElement('source');
        s2.src = 'settings-bg.mp4';
        s2.type = 'video/mp4';
        this.element.appendChild(s1);
        this.element.appendChild(s2);
        document.body.appendChild(this.element);
      }
    }
    return this.element;
  },

  play(targetVol, duration = 1.0) {
    const el = this.getElement();
    if (!el) return;
    this.targetVolume = targetVol;
    this.isFadingOut = false;
    this.isPlaying = true;

    if (this.fadeInterval) {
      clearInterval(this.fadeInterval);
      this.fadeInterval = null;
    }

    const settings = GameMusicController.getSettings();
    el.muted = settings.isMuted;

    if (el.paused) {
      el.volume = 0;
      const playPromise = el.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(err => {
          if (err && err.name === 'NotAllowedError') {
            GameMusicController.requestAutoplayUnlock();
          }
        });
      }
    }

    const startTime = performance.now();
    const startVol = el.volume;
    const endVol = settings.isMuted ? 0 : targetVol;
    const durMs = duration * 1000;

    this.fadeInterval = setInterval(() => {
      const elapsed = performance.now() - startTime;
      const progress = Math.min(1, elapsed / durMs);
      const v = startVol + (endVol - startVol) * progress;
      el.volume = Math.max(0, Math.min(1, v));
      if (progress >= 1) {
        clearInterval(this.fadeInterval);
        this.fadeInterval = null;
      }
    }, 30);
  },

  stop(duration = 0.6, immediate = false) {
    const el = this.getElement();
    if (!el) return;
    if (this.fadeInterval) {
      clearInterval(this.fadeInterval);
      this.fadeInterval = null;
    }
    this.isFadingOut = true;
    this.isPlaying = false;

    if (immediate || el.paused) {
      el.pause();
      el.volume = 0;
      this.isFadingOut = false;
      return;
    }

    const startTime = performance.now();
    const startVol = el.volume;
    const durMs = duration * 1000;

    this.fadeInterval = setInterval(() => {
      const elapsed = performance.now() - startTime;
      const progress = Math.min(1, elapsed / durMs);
      const v = startVol * (1 - progress);
      el.volume = Math.max(0, Math.min(1, v));
      if (progress >= 1) {
        clearInterval(this.fadeInterval);
        this.fadeInterval = null;
        el.pause();
        this.isFadingOut = false;
      }
    }, 30);
  },

  setVolume(vol) {
    const el = this.getElement();
    if (!el) return;
    const settings = GameMusicController.getSettings();
    el.muted = settings.isMuted;
    this.targetVolume = settings.isMuted ? 0 : vol;
    if (!this.isFadingOut && this.isPlaying) {
      if (this.fadeInterval) {
        clearInterval(this.fadeInterval);
        this.fadeInterval = null;
      }
      el.volume = this.targetVolume;
    }
  }
};

// ----------------------------------------------------------------------------
// 2. Creepy Ghost Town Lobby Background Music (Web Audio API procedural loop)
// ----------------------------------------------------------------------------
const CreepyLobbyAudio = {
  ctx: null,
  masterGain: null,
  submixGain: null,
  droneGain: null,
  droneFilter: null,
  droneOscs: [],
  droneLfo: null,
  droneLfoGain: null,
  windSource: null,
  windGain: null,
  windFilter: null,
  windLfo: null,
  windLfoGain: null,
  delayNode: null,
  delayFeedback: null,
  delayFilter: null,
  chimeTimeouts: [],
  isPlaying: false,
  isFadingOut: false,
  fadeTimer: null,
  currentMotifIndex: 0,

  start(targetVolume, duration = 1.2) {
    if (this.isPlaying && !this.isFadingOut) {
      this.setVolume(targetVolume);
      return;
    }

    if (this.fadeTimer) {
      clearTimeout(this.fadeTimer);
      this.fadeTimer = null;
    }

    const ctx = getAudioContext();
    if (!ctx) return;
    this.ctx = ctx;

    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    if (this.isPlaying && this.isFadingOut && this.masterGain) {
      this.isFadingOut = false;
      const now = ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(Math.max(0.0001, this.masterGain.gain.value), now);
      this.masterGain.gain.exponentialRampToValueAtTime(Math.max(0.0001, targetVolume), now + duration);
      this.scheduleChimes();
      return;
    }

    this.cleanupNodes();

    this.isPlaying = true;
    this.isFadingOut = false;
    const now = ctx.currentTime;

    // Master Gain & Submix
    this.masterGain = ctx.createGain();
    this.masterGain.gain.setValueAtTime(0.0001, now);
    this.masterGain.gain.exponentialRampToValueAtTime(Math.max(0.0001, targetVolume), now + duration);
    this.masterGain.connect(ctx.destination);

    this.submixGain = ctx.createGain();
    this.submixGain.gain.setValueAtTime(1.0, now);
    this.submixGain.connect(this.masterGain);

    // 1. Drone Layer: Deep, eerie detuned minor-key drone with low-pass breathing
    try {
      this.droneFilter = ctx.createBiquadFilter();
      this.droneFilter.type = 'lowpass';
      this.droneFilter.frequency.setValueAtTime(180, now);
      this.droneFilter.Q.setValueAtTime(2.8, now);

      this.droneLfo = ctx.createOscillator();
      this.droneLfo.type = 'sine';
      this.droneLfo.frequency.setValueAtTime(0.065, now);
      this.droneLfoGain = ctx.createGain();
      this.droneLfoGain.gain.setValueAtTime(65, now);
      this.droneLfo.connect(this.droneLfoGain);
      this.droneLfoGain.connect(this.droneFilter.frequency);
      this.droneLfo.start(now);

      this.droneGain = ctx.createGain();
      this.droneGain.gain.setValueAtTime(0.32, now);
      this.droneFilter.connect(this.droneGain);
      this.droneGain.connect(this.submixGain);

      const droneSpecs = [
        { freq: 73.42, type: 'sawtooth', detune: -7 },
        { freq: 73.42, type: 'triangle', detune: +6 },
        { freq: 55.00, type: 'sawtooth', detune: -4 },
        { freq: 87.31, type: 'sine',     detune: +4 },
        { freq: 110.0, type: 'sine',     detune: -5 }
      ];
      this.droneOscs = droneSpecs.map(spec => {
        const osc = ctx.createOscillator();
        osc.type = spec.type;
        osc.frequency.setValueAtTime(spec.freq, now);
        osc.detune.setValueAtTime(spec.detune, now);
        osc.connect(this.droneFilter);
        osc.start(now);
        return osc;
      });
    } catch (e) {
      console.warn('Lobby drone init error:', e);
    }

    // 2. Cold Wind / Ghostly Breath Texture Layer
    try {
      const sampleRate = ctx.sampleRate || 44100;
      const noiseLen = sampleRate * 3;
      const noiseBuffer = ctx.createBuffer(1, noiseLen, sampleRate);
      const data = noiseBuffer.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < noiseLen; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99765 * b0 + white * 0.0990460;
        b1 = 0.96300 * b1 + white * 0.1442111;
        b2 = 0.57000 * b2 + white * 0.3542289;
        data[i] = (b0 + b1 + b2) * 0.22;
      }

      this.windSource = ctx.createBufferSource();
      this.windSource.buffer = noiseBuffer;
      this.windSource.loop = true;

      this.windFilter = ctx.createBiquadFilter();
      this.windFilter.type = 'bandpass';
      this.windFilter.frequency.setValueAtTime(360, now);
      this.windFilter.Q.setValueAtTime(1.8, now);

      this.windLfo = ctx.createOscillator();
      this.windLfo.type = 'sine';
      this.windLfo.frequency.setValueAtTime(0.09, now);
      this.windLfoGain = ctx.createGain();
      this.windLfoGain.gain.setValueAtTime(160, now);
      this.windLfo.connect(this.windLfoGain);
      this.windLfoGain.connect(this.windFilter.frequency);
      this.windLfo.start(now);

      this.windGain = ctx.createGain();
      this.windGain.gain.setValueAtTime(0.24, now);
      this.windSource.connect(this.windFilter);
      this.windFilter.connect(this.windGain);
      this.windGain.connect(this.submixGain);
      this.windSource.start(now);
    } catch (e) {
      console.warn('Lobby wind texture init error:', e);
    }

    // 3. Delay & Feedback Loop for Chimes
    try {
      this.delayNode = ctx.createDelay(1.0);
      this.delayNode.delayTime.setValueAtTime(0.42, now);

      this.delayFeedback = ctx.createGain();
      this.delayFeedback.gain.setValueAtTime(0.40, now);

      this.delayFilter = ctx.createBiquadFilter();
      this.delayFilter.type = 'lowpass';
      this.delayFilter.frequency.setValueAtTime(1200, now);

      this.delayNode.connect(this.delayFilter);
      this.delayFilter.connect(this.delayFeedback);
      this.delayFeedback.connect(this.delayNode);
      this.delayNode.connect(this.submixGain);
    } catch (e) {
      console.warn('Lobby delay init error:', e);
    }

    // 4. Start Sparse Haunting Music Box Chimes
    this.scheduleChimes();
  },

  scheduleChimes() {
    this.clearChimeTimers();
    if (!this.isPlaying || this.isFadingOut) return;

    const motifs = [
      [ { note: 587.33, dur: 1.8 }, { note: 440.00, dur: 2.0 }, { note: 349.23, dur: 2.2 }, { note: 293.66, dur: 3.5 } ],
      [ { note: 349.23, dur: 1.6 }, { note: 440.00, dur: 1.8 }, { note: 554.37, dur: 2.2 }, { note: 587.33, dur: 3.5 } ],
      [ { note: 466.16, dur: 1.8 }, { note: 440.00, dur: 1.6 }, { note: 349.23, dur: 1.8 }, { note: 392.00, dur: 2.0 }, { note: 440.00, dur: 3.5 } ],
      [ { note: 587.33, dur: 1.6 }, { note: 554.37, dur: 2.0 }, { note: 466.16, dur: 2.2 }, { note: 440.00, dur: 3.5 } ],
      [ { note: 440.00, dur: 2.0 }, { note: 349.23, dur: 2.2 }, { note: 293.66, dur: 4.0 } ]
    ];

    const playNextMotif = () => {
      if (!this.isPlaying || this.isFadingOut) return;
      const motif = motifs[this.currentMotifIndex % motifs.length];
      this.currentMotifIndex++;

      let accumDelay = 0;
      motif.forEach(step => {
        const tId = setTimeout(() => {
          if (!this.isPlaying || this.isFadingOut) return;
          this.playChimeNote(step.note, 0.22);
        }, accumDelay * 1000);
        this.chimeTimeouts.push(tId);
        accumDelay += step.dur;
      });

      const silencePause = 5.0 + Math.random() * 3.0;
      const nextDelay = (accumDelay + silencePause) * 1000;
      const loopId = setTimeout(playNextMotif, nextDelay);
      this.chimeTimeouts.push(loopId);
    };

    const initTimer = setTimeout(playNextMotif, 2000);
    this.chimeTimeouts.push(initTimer);
  },

  playChimeNote(freq, velocity = 0.22) {
    if (!this.isPlaying || this.isFadingOut || !this.ctx || !this.submixGain) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    try {
      const osc1 = ctx.createOscillator();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(freq, now);

      const osc2 = ctx.createOscillator();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(freq * 2.756, now);

      const noteGain = ctx.createGain();
      noteGain.gain.setValueAtTime(0.0001, now);
      noteGain.gain.exponentialRampToValueAtTime(velocity, now + 0.008);
      noteGain.gain.exponentialRampToValueAtTime(0.0001, now + 2.3);

      const overtoneGain = ctx.createGain();
      overtoneGain.gain.setValueAtTime(velocity * 0.24, now);
      overtoneGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.9);

      osc1.connect(noteGain);
      osc2.connect(overtoneGain);
      overtoneGain.connect(noteGain);

      noteGain.connect(this.submixGain);
      if (this.delayNode) {
        noteGain.connect(this.delayNode);
      }

      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + 2.5);
      osc2.stop(now + 2.5);
    } catch (e) {
      console.warn('Lobby chime play error:', e);
    }
  },

  stop(duration = 0.8, immediate = false) {
    this.clearChimeTimers();

    if (!this.isPlaying && !this.masterGain) return;
    this.isFadingOut = true;

    if (immediate || !this.masterGain || !this.ctx) {
      this.isPlaying = false;
      this.isFadingOut = false;
      this.cleanupNodes();
      return;
    }

    if (this.fadeTimer) {
      clearTimeout(this.fadeTimer);
      this.fadeTimer = null;
    }

    const now = this.ctx.currentTime;
    try {
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(Math.max(0.0001, this.masterGain.gain.value), now);
      this.masterGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    } catch (e) {}

    this.fadeTimer = setTimeout(() => {
      if (this.isFadingOut) {
        this.isPlaying = false;
        this.isFadingOut = false;
        this.cleanupNodes();
      }
    }, Math.round(duration * 1000) + 40);
  },

  setVolume(vol, rampTime = 0.05) {
    if (this.masterGain && this.ctx && this.isPlaying && !this.isFadingOut) {
      const now = this.ctx.currentTime;
      try {
        this.masterGain.gain.cancelScheduledValues(now);
        this.masterGain.gain.setTargetAtTime(Math.max(0.0001, vol), now, rampTime);
      } catch (e) {}
    }
  },

  clearChimeTimers() {
    this.chimeTimeouts.forEach(t => clearTimeout(t));
    this.chimeTimeouts = [];
  },

  cleanupNodes() {
    this.clearChimeTimers();
    if (this.fadeTimer) {
      clearTimeout(this.fadeTimer);
      this.fadeTimer = null;
    }

    this.droneOscs.forEach(osc => {
      try { osc.stop(); osc.disconnect(); } catch (e) {}
    });
    this.droneOscs = [];

    if (this.droneLfo) {
      try { this.droneLfo.stop(); this.droneLfo.disconnect(); } catch (e) {}
      this.droneLfo = null;
    }
    if (this.droneLfoGain) {
      try { this.droneLfoGain.disconnect(); } catch (e) {}
      this.droneLfoGain = null;
    }
    if (this.droneFilter) {
      try { this.droneFilter.disconnect(); } catch (e) {}
      this.droneFilter = null;
    }
    if (this.droneGain) {
      try { this.droneGain.disconnect(); } catch (e) {}
      this.droneGain = null;
    }

    if (this.windSource) {
      try { this.windSource.stop(); this.windSource.disconnect(); } catch (e) {}
      this.windSource = null;
    }
    if (this.windLfo) {
      try { this.windLfo.stop(); this.windLfo.disconnect(); } catch (e) {}
      this.windLfo = null;
    }
    if (this.windLfoGain) {
      try { this.windLfoGain.disconnect(); } catch (e) {}
      this.windLfoGain = null;
    }
    if (this.windFilter) {
      try { this.windFilter.disconnect(); } catch (e) {}
      this.windFilter = null;
    }
    if (this.windGain) {
      try { this.windGain.disconnect(); } catch (e) {}
      this.windGain = null;
    }

    if (this.delayNode) {
      try { this.delayNode.disconnect(); } catch (e) {}
      this.delayNode = null;
    }
    if (this.delayFeedback) {
      try { this.delayFeedback.disconnect(); } catch (e) {}
      this.delayFeedback = null;
    }
    if (this.delayFilter) {
      try { this.delayFilter.disconnect(); } catch (e) {}
      this.delayFilter = null;
    }

    if (this.submixGain) {
      try { this.submixGain.disconnect(); } catch (e) {}
      this.submixGain = null;
    }
    if (this.masterGain) {
      try { this.masterGain.disconnect(); } catch (e) {}
      this.masterGain = null;
    }
  }
};

// ----------------------------------------------------------------------------
// 3. Central Game Audio / Music State Controller
// ----------------------------------------------------------------------------
const GameMusicController = {
  currentTrack: 'NONE',
  targetTrack: 'NONE',
  isUnlocked: false,
  hasBoundUnlock: false,
  transitionToken: 0,
  syncInterval: null,

  init() {
    this.setupAutoplayUnlock();
    this.syncState();
    if (!this.syncInterval) {
      this.syncInterval = setInterval(() => {
        this.syncState();
      }, 500);
    }
  },

  getSettings() {
    let s = (typeof window !== 'undefined' && window.__gameSettings) ? window.__gameSettings : null;
    if (!s) {
      try {
        s = JSON.parse(localStorage.getItem('ghosttown_settings'));
      } catch (e) {}
    }
    const master = s && typeof s.masterVolume === 'number' ? s.masterVolume : 100;
    const music = s && typeof s.musicVolume === 'number' ? s.musicVolume : (s && typeof s.ambienceVolume === 'number' ? s.ambienceVolume : 70);
    const isMuted = Boolean(s && s.muteAll);
    const volume = isMuted ? 0 : Math.max(0, Math.min(1, (master / 100) * (music / 100)));
    return { master, music, isMuted, volume };
  },

  setupAutoplayUnlock() {
    if (this.hasBoundUnlock) return;
    this.hasBoundUnlock = true;

    const unlockHandler = () => {
      this.isUnlocked = true;
      ['pointerdown', 'keydown', 'click', 'touchstart'].forEach(evt => {
        window.removeEventListener(evt, unlockHandler, true);
        document.removeEventListener(evt, unlockHandler, true);
      });

      const ctx = getAudioContext();
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const state = this.determineState();
      if (state === 'MENU' || state === 'LOBBY') {
        this.setTrack(state, true);
      }
    };

    ['pointerdown', 'keydown', 'click', 'touchstart'].forEach(evt => {
      window.addEventListener(evt, unlockHandler, true);
      document.addEventListener(evt, unlockHandler, true);
    });
  },

  requestAutoplayUnlock() {
    this.setupAutoplayUnlock();
  },

  determineState() {
    const splash = document.getElementById('intro-splash');
    const splashVisible = splash && splash.style.display !== 'none' && !splash.classList.contains('splash-fade-out');
    const menuEl = document.getElementById('main-menu');
    const menuVisible = menuEl && !menuEl.classList.contains('hidden');

    if (!hasJoined || menuVisible || splashVisible) {
      return 'MENU';
    }

    const inLobbyZone = currentZone && (currentZone.id === LOBBY_AREA.id || currentZone.id === 'stagingLobby');
    const isWaiting = matchState === 'waiting' || (players && myId && players[myId] && players[myId].role === 'waiting');
    const lobbyPanelEl = document.getElementById('lobbyPanel');
    const lobbyPanelVisible = lobbyPanelEl && !lobbyPanelEl.classList.contains('hidden');

    if (inLobbyZone || isWaiting || lobbyPanelVisible) {
      return 'LOBBY';
    }

    return 'NONE';
  },

  syncState() {
    const target = this.determineState();
    this.setTrack(target);
  },

  setTrack(target, force = false) {
    if (this.targetTrack === target && !force) return;
    this.targetTrack = target;
    const token = ++this.transitionToken;

    const settings = this.getSettings();
    const vol = settings.volume;

    if (target === 'MENU') {
      CreepyLobbyAudio.stop(0.6);
      MainMenuAudio.play(vol, 1.0);
      this.currentTrack = 'MENU';
    } else if (target === 'LOBBY') {
      MainMenuAudio.stop(0.6);
      CreepyLobbyAudio.start(vol, 1.2);
      this.currentTrack = 'LOBBY';
    } else {
      MainMenuAudio.stop(0.6);
      CreepyLobbyAudio.stop(0.6);
      this.currentTrack = 'NONE';
    }
  },

  updateVolumes() {
    const settings = this.getSettings();
    const vol = settings.volume;
    MainMenuAudio.setVolume(vol);
    CreepyLobbyAudio.setVolume(vol);
  }
};

window.__gameMusicController = GameMusicController;
GameMusicController.init();

const FOUNTAIN_PARTICLE_COUNT = 500;  // particles per fountain
const FOUNTAIN_SPAWN_OFFSET_Y = 60;   // particles emit this far above each fountain's origin
const FOUNTAIN_BASIN_OFFSET_Y = -5;   // particles respawn once they fall this far below the origin
const FOUNTAIN_GRAVITY = 60;

const mapMeshes = [];
let propMeshes = [];
const playerMeshes = {};
const tracers = [];

let lobbyComputerGroup = null;
let lobbyComputerCubeMat = null;
let lobbyWormsList = [];
let lobbyHandState = null;
let lobbyHandAgitation = 0;
let lobbyModelHovered = false;
let lobbyGlowLight = null;
let lobbyBloodMat = null;
let lobbyBloodMoon = null;
let lobbyRitualLight = null;
let lobbyRitualFlare = 0.0;
let lobbyFlamesList = [];
let lobbyRisingHandsGroup = null;
let lobbyRisingHandsList = [];
let lobbyLastPlayerInRitual = false;
let lobbyLastLocalInRitual = false;
let lobbyLastZombieRoarTime = -999;
let activeLobbyRoarState = null;
let crateTemplate = null;
let ghoulTemplate = null;
let npcMixers = {};

const GHOUL_MAX_HITS      = 8;
const NPC_POS_LERP_SPEED  = 12;
const NPC_ANIM_BLEND_SPEED= 6;
const NPC_WALK_TIME_SCALE = 1.0;
const NPC_RUN_TIME_SCALE  = 1.7;
const NPC_FACE_MIN_DIST_SQ= 0.25;

const frameClock = new THREE.Clock();

const tmpForward = new THREE.Vector3();
const tmpRight = new THREE.Vector3();
const tmpDir = new THREE.Vector3();
const tmpMinimapDir = new THREE.Vector3();
const npcScratch = new THREE.Vector3();

const DAY_CYCLE_MS       = 120000;
let clientTimeOfDay      = 0.0;
let clientCycleDurationMs = DAY_CYCLE_MS;
let hasReceivedTimeSync  = false;

const SUN_ORBIT_RADIUS   = 1800;
const SUN_DISTANCE_Y     = 2200;
const DAYTIME_INTENSITY  = 0.9;
const NIGHTTIME_INTENSITY = 0.0;
const DAY_HEMISPHERE     = 0.5;
const NIGHT_HEMISPHERE   = 0.12;
const SUN_WARMUP_SPEED   = 1.5;
const DAY_GROUND_COLOR   = new THREE.Color(0x6b4630);
const NIGHT_SKY_COLOR    = new THREE.Color(0x0a1020);
const NIGHT_FOG_COLOR    = new THREE.Color(0x10151f);
const DAY_AMBIENT        = 0.75;
const NIGHT_AMBIENT      = 0.2;

const _sunPos = new THREE.Vector3();
const _sunColor = new THREE.Color();
const _hemiColor = new THREE.Color();

function sunElevationToDaylight(height) {
  return THREE.MathUtils.clamp(height * SUN_WARMUP_SPEED, 0, 1);
}

function reconcileTimeOfDay(targetTimeOfDay, cycleDuration) {
  if (typeof cycleDuration === 'number' && Number.isFinite(cycleDuration) && cycleDuration > 0) {
    clientCycleDurationMs = cycleDuration;
  }
  if (typeof targetTimeOfDay !== 'number' || !Number.isFinite(targetTimeOfDay)) {
    return;
  }

  const normalizedTarget = ((targetTimeOfDay % 1.0) + 1.0) % 1.0;

  if (!hasReceivedTimeSync) {
    clientTimeOfDay = normalizedTarget;
    hasReceivedTimeSync = true;
    return;
  }

  let diff = normalizedTarget - clientTimeOfDay;
  while (diff < -0.5) diff += 1.0;
  while (diff > 0.5) diff -= 1.0;

  if (Math.abs(diff) > 0.05) {
    clientTimeOfDay = normalizedTarget;
  } else {
    clientTimeOfDay = ((clientTimeOfDay + diff * 0.25) % 1.0 + 1.0) % 1.0;
  }
}

function isPlayerInLobbyArea() {
  if (matchState === 'waiting') return true;
  if (currentZone && (currentZone.id === LOBBY_AREA.id || currentZone.id === 'stagingLobby')) return true;
  if (players && myId && players[myId] && players[myId].role === 'waiting') return true;
  if (Math.hypot(localX - LOBBY_COMPUTER_X, localZ - LOBBY_COMPUTER_Z) < 500) return true;
  return false;
}

function restoreInGameFog() {
  if (!scene) return;
  const daylight = sunElevationToDaylight(Math.sin(clientTimeOfDay * Math.PI * 2));
  const fogColor = new THREE.Color().copy(_sunColor.set(0xcde6c7)).lerp(NIGHT_FOG_COLOR, 1 - daylight);
  const isProp = myRole === 'prop' && amAlive !== false;
  const targetFar = isProp ? Number(window.__activePropFog || 200) : Number(window.__activeHunterFog || 550);
  const targetNear = isProp ? Math.max(10, Math.round(targetFar * 0.2)) : Math.max(30, Math.round(targetFar * 0.25));

  if (!scene.fog || !(scene.fog instanceof THREE.Fog)) {
    scene.fog = new THREE.Fog(fogColor, targetNear, targetFar);
  } else {
    scene.fog.color.copy(fogColor);
    scene.fog.near = targetNear;
    scene.fog.far = targetFar;
  }
  if (typeof window.__updateRoleFog === 'function') {
    try { window.__updateRoleFog(myRole, amAlive, matchState); } catch (e) {}
  }
}

function updateDayNightCycle(dt) {
  if (!directionalLight || !hemisphereLight || !sunTarget) return;

  if (typeof dt === 'number' && Number.isFinite(dt) && dt > 0 && clientCycleDurationMs > 0) {
    clientTimeOfDay = (clientTimeOfDay + dt / (clientCycleDurationMs / 1000)) % 1.0;
    if (clientTimeOfDay < 0) clientTimeOfDay += 1.0;
  }

  const inLobby = isPlayerInLobbyArea();

  if (lobbyBloodMoon) {
    lobbyBloodMoon.visible = inLobby;
  }
  const stagingVisuals = scene ? scene.getObjectByName('stagingLobbyVisuals') : null;
  if (stagingVisuals) {
    stagingVisuals.visible = inLobby;
  }

  // 1. Permanent night lobby with cool moonlight & FogExp2 ONLY while in lobby
  if (inLobby) {
    if (scene) {
      scene.background.set(0x060810); // deep eerie midnight night sky
      if (!scene.fog || !(scene.fog instanceof THREE.FogExp2)) {
        scene.fog = new THREE.FogExp2(0x07090e, 0.0033);
      } else {
        scene.fog.color.set(0x07090e);
        scene.fog.density = 0.0033;
      }
    }

    // Soft cool silver-white moonlight: cool-tinted directional light angled down onto lobby floor & tree trunk
    directionalLight.position.set(LOBBY_COMPUTER_X + 110, 240, LOBBY_COMPUTER_Z - 130);
    sunTarget.position.set(LOBBY_COMPUTER_X, 0, LOBBY_COMPUTER_Z);
    directionalLight.target.position.copy(sunTarget.position);
    directionalLight.target.updateMatrixWorld();
    directionalLight.color.set(0xd0e2ff); // cool silver-white moonlight
    directionalLight.intensity = 0.65;

    // Low cool hemisphere fill
    hemisphereLight.color.set(0x324260); // cool moonlight sky tint
    hemisphereLight.groundColor.set(0x181412); // dark earthy soil base
    hemisphereLight.intensity = 0.28;

    // Low cool ambient fill
    if (ambientLight) {
      ambientLight.color.set(0x222c3d);
      ambientLight.intensity = 0.24;
    }
    return;
  }

  // 2. Critical In-Game Isolation: Full restore of original in-game fog, sky, and server-authoritative timeSync day/night lighting
  if (scene) {
    if (!scene.fog || !(scene.fog instanceof THREE.Fog)) {
      restoreInGameFog();
    }
  }
  if (ambientLight) {
    ambientLight.color.set(0xffffff);
  }
  sunTarget.position.set(worldWidth / 2, 0, worldHeight / 2);

  const dayPhase = clientTimeOfDay;
  const angle = dayPhase * Math.PI * 2;

  _sunPos.set(
    Math.cos(angle) * SUN_ORBIT_RADIUS,
    0,
    Math.sin(angle) * SUN_ORBIT_RADIUS
  );

  const sunHeight = Math.sin(angle);
  _sunPos.y = Math.max(sunHeight, -0.15) * SUN_DISTANCE_Y;
  directionalLight.position.copy(_sunPos);
  directionalLight.target.position.copy(sunTarget.position);
  directionalLight.target.updateMatrixWorld();

  const daylight = sunElevationToDaylight(sunHeight);

  _sunColor.copy(NIGHT_SKY_COLOR);
  if (daylight > 0) {
    _sunColor.copy(_hemiColor.set(0xffb27a)).lerp(_hemiColor.set(0xffffff), daylight);
  }
  directionalLight.color.copy(_sunColor);
  directionalLight.intensity = NIGHTTIME_INTENSITY + (DAYTIME_INTENSITY - NIGHTTIME_INTENSITY) * daylight;

  _hemiColor.copy(NIGHT_SKY_COLOR);
  _hemiColor.lerp(_hemiColor.set(0xffc9a3), 0.25 * daylight);
  _hemiColor.lerp(_hemiColor.set(0xffffff), Math.max(0, daylight - 0.5) * 2 * 0.55);
  hemisphereLight.color.copy(_hemiColor);
  hemisphereLight.groundColor.copy(DAY_GROUND_COLOR);
  hemisphereLight.intensity = NIGHT_HEMISPHERE + (DAY_HEMISPHERE - NIGHT_HEMISPHERE) * daylight;

  if (ambientLight) {
    ambientLight.intensity = NIGHT_AMBIENT + (DAY_AMBIENT - NIGHT_AMBIENT) * daylight;
  }
  if (scene) {
    scene.background.copy(_sunColor.set(0x87ceeb)).lerp(NIGHT_SKY_COLOR, 1 - daylight);
    if (scene.fog && scene.fog.color) {
      scene.fog.color.copy(_sunColor.set(0xcde6c7)).lerp(NIGHT_FOG_COLOR, 1 - daylight);
    }
  }
}

function disposeZoneVisuals(group) {
  if (!group) return;
  group.traverse((object) => {
    if (object.geometry) object.geometry.dispose();
    const materials = object.material ? (Array.isArray(object.material) ? object.material : [object.material]) : [];
    for (const material of materials) {
      if (material.map) material.map.dispose();
      material.dispose();
    }
  });
}

function createPowerShieldTexture(repeatX, repeatY) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.fillRect(0, 0, 256, 256);

  for (let i = 0; i <= 256; i += 32) {
    const major = i % 128 === 0;
    ctx.strokeStyle = major ? 'rgba(255,255,255,1)' : 'rgba(255,255,255,0.62)';
    ctx.lineWidth = major ? 3 : 1;
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 256);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(256, i);
    ctx.stroke();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(Math.max(1, repeatX), Math.max(1, repeatY));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function createZoneVisuals(zone) {
  if (!scene || !zone) return;
  if (zoneVisualGroup) {
    scene.remove(zoneVisualGroup);
    disposeZoneVisuals(zoneVisualGroup);
    zoneVisualGroup = null;
  }
  // Completely remove upper grid shield walls in the staging lobby so the night sky and moon stay open
  if (zone.id === LOBBY_AREA.id || zone.id === 'stagingLobby') {
    return;
  }

  zoneVisualGroup = new THREE.Group();
  zoneVisualGroup.name = 'districtPowerShield';
  const shieldHeight = 180;

  const makeShieldWall = (length, x, z, rotationY = 0) => {
    const texture = createPowerShieldTexture(length / 140, shieldHeight / 45);
    const material = new THREE.MeshBasicMaterial({
      color: 0x00ffff,
      map: texture,
      transparent: true,
      opacity: 0.2,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const geometry = new THREE.PlaneGeometry(length, shieldHeight);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, shieldHeight / 2, z);
    mesh.rotation.y = rotationY;
    mesh.renderOrder = 3;
    zoneVisualGroup.add(mesh);

    const edgeMaterial = new THREE.LineBasicMaterial({
      color: 0x00ffff,
      transparent: true,
      opacity: 0.62,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(geometry), edgeMaterial);
    edge.position.copy(mesh.position);
    edge.rotation.copy(mesh.rotation);
    edge.renderOrder = 4;
    zoneVisualGroup.add(edge);
  };

  const width = zone.maxX - zone.minX;
  const depth = zone.maxZ - zone.minZ;
  const centerX = (zone.minX + zone.maxX) / 2;
  const centerZ = (zone.minZ + zone.maxZ) / 2;
  makeShieldWall(width, centerX, zone.minZ);
  makeShieldWall(width, centerX, zone.maxZ);
  makeShieldWall(depth, zone.minX, centerZ, Math.PI / 2);
  makeShieldWall(depth, zone.maxX, centerZ, Math.PI / 2);

  scene.add(zoneVisualGroup);
}

// --- Procedural Lobby Center Model: Gnarled Tree Trunk, Crawling Worms & Severed Hand ---

function buildLobbyTreeTrunk() {
  // Height resized to chest height (~60.6% of player standing height 13.2, well below eye level 12)
  const trunkHeight = 8.0;
  const radiusTop = 6.0;
  const radiusBottom = 8.6;
  const radialSegments = 14;
  const heightSegments = 10;

  const trunkGeo = new THREE.CylinderGeometry(radiusTop, radiusBottom, trunkHeight, radialSegments, heightSegments, false);
  const pos = trunkGeo.attributes.position;
  const v = new THREE.Vector3();

  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const angle = Math.atan2(v.z, v.x);
    const r = Math.hypot(v.x, v.z);

    if (r > 0.5) {
      // Rough vertical bark ridges
      const ridge1 = Math.cos(angle * 7) * 0.75;
      const ridge2 = Math.sin(angle * 12 + v.y * 0.55) * 0.38;
      // Irregular weathered bark gnarls
      const gnarl = Math.sin(v.y * 0.65) * 0.55 + Math.cos(angle * 3 + v.y * 0.8) * 0.40;
      // Low-poly faceted surface roughness
      const noise = (Math.sin(v.x * 2.3 + v.y * 3.1) * Math.cos(v.z * 2.7)) * 0.32;
      const newR = Math.max(0.4, r + ridge1 + ridge2 + gnarl + noise);

      const swayX = Math.sin(v.y * 0.25) * 0.35;
      const swayZ = Math.cos(v.y * 0.22) * 0.28;

      pos.setXYZ(i, (v.x / r) * newR + swayX, v.y, (v.z / r) * newR + swayZ);
    }
  }
  trunkGeo.computeVertexNormals();

  const trunkMat = new THREE.MeshStandardMaterial({
    color: 0x241a15, // weathered dark charcoal-brown bark
    roughness: 0.96,
    metalness: 0.04,
    flatShading: true
  });
  const trunkMesh = new THREE.Mesh(trunkGeo, trunkMat);
  trunkMesh.position.set(0, trunkHeight * 0.5, 0);
  trunkMesh.castShadow = true;
  trunkMesh.receiveShadow = true;
  return { mesh: trunkMesh, mat: trunkMat, height: trunkHeight, radiusTop, radiusBottom };
}

function buildLobbyRoots(trunkMat) {
  const rootGroup = new THREE.Group();
  rootGroup.name = 'lobbyRoots';
  const rootCount = 12; // 10-14 crooked roots flaring outward

  for (let i = 0; i < rootCount; i++) {
    const baseAngle = (i / rootCount) * Math.PI * 2 + (Math.sin(i * 3.7) * 0.18);
    const length = 20 + Math.abs(Math.sin(i * 2.1)) * 14;
    const curvePoints = [];

    const numPts = 6;
    for (let p = 0; p < numPts; p++) {
      const t = p / (numPts - 1);
      const dist = 8.0 + t * (length - 8.0);
      // Floor is at y = 0.35; keep roots flush with the lobby floor at y = 0.36
      const y = Math.max(0.36, 1.4 * Math.pow(1 - t, 1.6) + (p === numPts - 1 ? 0.36 : 0.38));
      const lateralWiggle = Math.sin(t * 4.2 + i * 1.5) * (1.6 + t * 3.5);
      const angle = baseAngle + (lateralWiggle / dist);
      curvePoints.push(new THREE.Vector3(Math.cos(angle) * dist, y, Math.sin(angle) * dist));
    }

    const rootCurve = new THREE.CatmullRomCurve3(curvePoints);
    const tubularSegments = 8;
    const radialSegments = 4;
    const rootGeo = new THREE.TubeGeometry(rootCurve, tubularSegments, 1.25, radialSegments, false);

    // Taper root geometry from base to tip
    const pos = rootGeo.attributes.position;
    for (let s = 0; s <= tubularSegments; s++) {
      const u = s / tubularSegments;
      const centerPt = rootCurve.getPointAt(u);
      const taper = Math.max(0.16, 1.0 - u * 0.82);
      for (let r = 0; r <= radialSegments; r++) {
        const idx = s * (radialSegments + 1) + r;
        const vx = pos.getX(idx);
        const vy = pos.getY(idx);
        const vz = pos.getZ(idx);
        pos.setXYZ(
          idx,
          centerPt.x + (vx - centerPt.x) * taper,
          centerPt.y + (vy - centerPt.y) * taper,
          centerPt.z + (vz - centerPt.z) * taper
        );
      }
    }
    rootGeo.computeVertexNormals();

    const rootMesh = new THREE.Mesh(rootGeo, trunkMat);
    rootMesh.castShadow = true;
    rootMesh.receiveShadow = true;
    rootGroup.add(rootMesh);

    // Branching: roots have secondary smaller gnarled root tips flush with floor
    if (i % 2 === 0) {
      const branchOriginIdx = 2;
      const forkPt = curvePoints[branchOriginIdx].clone();
      const branchPoints = [forkPt];
      const branchAngle = baseAngle + (i % 4 === 0 ? 0.45 : -0.45);
      const branchLength = 8 + (i % 3) * 3.5;
      for (let bp = 1; bp <= 3; bp++) {
        const bt = bp / 3;
        const bDist = forkPt.length() + bt * branchLength;
        const by = Math.max(0.36, forkPt.y * (1 - bt) + 0.36);
        const bAngle = branchAngle + Math.sin(bt * 3.1) * 0.18;
        branchPoints.push(new THREE.Vector3(Math.cos(bAngle) * bDist, by, Math.sin(bAngle) * bDist));
      }
      const branchCurve = new THREE.CatmullRomCurve3(branchPoints);
      const branchGeo = new THREE.TubeGeometry(branchCurve, 5, 0.65, 4, false);
      const bPos = branchGeo.attributes.position;
      for (let s = 0; s <= 5; s++) {
        const u = s / 5;
        const centerPt = branchCurve.getPointAt(u);
        const taper = Math.max(0.18, 1.0 - u * 0.8);
        for (let r = 0; r <= 4; r++) {
          const idx = s * 5 + r;
          const vx = bPos.getX(idx);
          const vy = bPos.getY(idx);
          const vz = bPos.getZ(idx);
          bPos.setXYZ(idx, centerPt.x + (vx - centerPt.x) * taper, centerPt.y + (vy - centerPt.y) * taper, centerPt.z + (vz - centerPt.z) * taper);
        }
      }
      branchGeo.computeVertexNormals();
      const branchMesh = new THREE.Mesh(branchGeo, trunkMat);
      branchMesh.castShadow = true;
      rootGroup.add(branchMesh);
    }
  }
  return rootGroup;
}

function buildLobbyVines(trunkHeight) {
  const vineGroup = new THREE.Group();
  vineGroup.name = 'lobbyVines';
  const vineMat = new THREE.MeshStandardMaterial({
    color: 0x363b22, // dull dead olive-brown
    roughness: 0.88,
    metalness: 0.06,
    flatShading: true
  });
  const thornMat = new THREE.MeshStandardMaterial({
    color: 0x1f2415, // dark sharp thorn
    roughness: 0.82,
    metalness: 0.1,
    flatShading: true
  });

  const numVines = 6; // criss-crossing helical vines wrapping to chest height
  for (let v = 0; v < numVines; v++) {
    const isClockwise = (v % 2 === 0);
    const startAngle = (v / numVines) * Math.PI * 2;
    const numPts = 16;
    const vinePoints = [];

    for (let p = 0; p < numPts; p++) {
      const t = p / (numPts - 1);
      const y = 0.5 + t * (trunkHeight - 0.9);
      const normY = y / trunkHeight;
      const baseR = 8.6 - (8.6 - 6.0) * normY + 0.36;
      const rot = (isClockwise ? 1 : -1) * (1.5 * Math.PI * t);
      const angle = startAngle + rot + Math.sin(t * 6.0 + v) * 0.14;
      const r = baseR + Math.sin(t * 10.0 + v * 2) * 0.18;
      vinePoints.push(new THREE.Vector3(Math.cos(angle) * r, y, Math.sin(angle) * r));
    }

    const vineCurve = new THREE.CatmullRomCurve3(vinePoints);
    const vineGeo = new THREE.TubeGeometry(vineCurve, 18, 0.32, 4, false);
    const vineMesh = new THREE.Mesh(vineGeo, vineMat);
    vineMesh.castShadow = true;
    vineGroup.add(vineMesh);

    // Small sharp low-poly cone thorns along vines
    const thornCount = 7;
    const thornGeo = new THREE.ConeGeometry(0.22, 0.55, 4);
    thornGeo.translate(0, 0.275, 0);

    for (let th = 1; th <= thornCount; th++) {
      const u = th / (thornCount + 1);
      const pt = vineCurve.getPointAt(u);
      const thornMesh = new THREE.Mesh(thornGeo, thornMat);
      thornMesh.position.copy(pt);
      const outward = new THREE.Vector3(pt.x, 0, pt.z).normalize();
      thornMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), outward);
      vineGroup.add(thornMesh);
    }
  }
  return { group: vineGroup, mat: vineMat };
}

function buildLobbyBloodyTopAndDrips(trunkHeight) {
  const bloodGroup = new THREE.Group();
  bloodGroup.name = 'lobbyBlood';

  // Thick glossy dark-crimson blood material (#5a0404 / #7a0808, very low roughness ~0.10–0.12)
  const bloodMat = new THREE.MeshStandardMaterial({
    color: 0x5a0404, // dark crimson (#5a0404)
    roughness: 0.10, // very low roughness so it catches cool moonlight with wet gloss
    metalness: 0.18,
    emissive: 0x180202,
    emissiveIntensity: 0.28,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    flatShading: true
  });

  const bloodMatAlt = new THREE.MeshStandardMaterial({
    color: 0x7a0808, // rich wet dark-crimson streak/puddle variant (#7a0808)
    roughness: 0.11, // very low roughness
    metalness: 0.18,
    emissive: 0x220303,
    emissiveIntensity: 0.28,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    flatShading: true
  });

  // 1. Top pool at trunk top surface
  const poolRadius = 6.05;
  const poolGeo = new THREE.CylinderGeometry(poolRadius, poolRadius * 1.01, 0.36, 16, 1);
  const pPos = poolGeo.attributes.position;
  for (let i = 0; i < pPos.count; i++) {
    const px = pPos.getX(i);
    const py = pPos.getY(i);
    const pz = pPos.getZ(i);
    const r = Math.hypot(px, pz);
    if (r > 0.5) {
      const angle = Math.atan2(pz, px);
      const ripple = Math.sin(angle * 7) * 0.24 + Math.cos(angle * 13) * 0.15;
      pPos.setXYZ(i, (px / r) * (r + ripple), py, (pz / r) * (r + ripple));
    }
  }
  poolGeo.computeVertexNormals();

  const poolMesh = new THREE.Mesh(poolGeo, bloodMat);
  poolMesh.position.set(0, trunkHeight + 0.10, 0);
  poolMesh.castShadow = true;
  poolMesh.receiveShadow = true;
  bloodGroup.add(poolMesh);

  // 2. Thick glossy streaks dripping all the way from top rim down the entire trunk onto the floor
  const dripCount = 22; // dense blood flow coverage around trunk
  for (let d = 0; d < dripCount; d++) {
    const angle = (d / dripCount) * Math.PI * 2 + Math.sin(d * 3.3) * 0.16;
    const isFullStreak = (d % 3 !== 2); // ~15 streaks reach all the way down to floor
    const startY = trunkHeight + 0.08;
    const endY = isFullStreak ? 0.36 : (trunkHeight * 0.35 + Math.abs(Math.sin(d * 2.1)) * 2.5);

    const steps = isFullStreak ? 10 : 6;
    const dripPts = [];
    for (let s = 0; s <= steps; s++) {
      const st = s / steps;
      const cy = startY - st * (startY - endY);
      const normY = Math.max(0, Math.min(1, cy / trunkHeight));
      const cr = 8.6 - (8.6 - 6.0) * normY + 0.18 + Math.sin(normY * 8.0 + d * 1.5) * 0.12;
      const sway = Math.sin(st * 4.5 + d * 1.7) * 0.16 + Math.cos(st * 7.0 + d) * 0.08;
      dripPts.push(new THREE.Vector3(Math.cos(angle + sway) * cr, cy, Math.sin(angle + sway) * cr));
    }

    const dripCurve = new THREE.CatmullRomCurve3(dripPts);
    const tubeRadius = (d % 2 === 0) ? 0.38 : 0.46; // thick viscous streaks
    const dripGeo = new THREE.TubeGeometry(dripCurve, steps, tubeRadius, 4, false);
    const dPos = dripGeo.attributes.position;
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      const centerPt = dripCurve.getPointAt(u);
      // Taper slightly from top rim, bulbous at bottom floor pooling
      const taper = isFullStreak
        ? ((u > 0.85) ? (1.1 + (u - 0.85) * 0.8) : Math.max(0.4, 1.0 - u * 0.25))
        : ((u > 0.85) ? 0.85 : Math.max(0.35, 1.0 - u * 0.55));
      for (let r = 0; r <= 4; r++) {
        const idx = s * 5 + r;
        const vx = dPos.getX(idx);
        const vy = dPos.getY(idx);
        const vz = dPos.getZ(idx);
        dPos.setXYZ(idx, centerPt.x + (vx - centerPt.x) * taper, centerPt.y + (vy - centerPt.y) * taper, centerPt.z + (vz - centerPt.z) * taper);
      }
    }
    dripGeo.computeVertexNormals();

    const curMat = (d % 3 === 0) ? bloodMatAlt : bloodMat;
    const dripMesh = new THREE.Mesh(dripGeo, curMat);
    dripMesh.castShadow = true;
    bloodGroup.add(dripMesh);

    // If streak hits the floor, add a blood splash blob at floor base; otherwise teardrop droplet
    const lastPt = dripPts[dripPts.length - 1];
    if (isFullStreak) {
      const splatGeo = new THREE.CylinderGeometry(0.7 + (d % 4) * 0.25, 0.9 + (d % 4) * 0.25, 0.08, 6);
      const splatMesh = new THREE.Mesh(splatGeo, curMat);
      splatMesh.position.set(lastPt.x, 0.37, lastPt.z);
      splatMesh.rotation.y = d * 1.1;
      bloodGroup.add(splatMesh);
    } else {
      const dropletGeo = new THREE.SphereGeometry(0.32, 4, 3);
      const droplet = new THREE.Mesh(dropletGeo, curMat);
      droplet.position.copy(lastPt);
      bloodGroup.add(droplet);
    }
  }

  // 3. Expanded irregular, wet glossy dark-crimson blood puddles spreading across soil & between roots
  // Floor is at y = 0.35; puddles sit slightly offset at y = 0.370-0.374 with polygonOffset to prevent z-fighting
  const puddleSegments = 48;
  const puddleIndices = [];
  const puddleVertices = [];

  // Center vertex
  puddleVertices.push(0, 0.370, 0);

  for (let i = 0; i < puddleSegments; i++) {
    const angle = (i / puddleSegments) * Math.PI * 2;
    // Multi-harmonic irregular lobes spreading between roots and out onto dark soil
    const lobe1 = Math.sin(angle * 6 + 0.4) * 4.8;
    const lobe2 = Math.cos(angle * 9 + 1.2) * 3.2;
    const lobe3 = Math.sin(angle * 13 + 0.8) * 2.1;
    const lobe4 = Math.cos(angle * 4 - 0.5) * 3.5;
    const r = 16.5 + lobe1 + lobe2 + lobe3 + lobe4; // spreads 12 to 26 units outward
    puddleVertices.push(Math.cos(angle) * r, 0.370, Math.sin(angle) * r);
  }

  for (let i = 1; i <= puddleSegments; i++) {
    const next = (i % puddleSegments) + 1;
    puddleIndices.push(0, i, next);
  }

  const puddleGeo = new THREE.BufferGeometry();
  puddleGeo.setAttribute('position', new THREE.Float32BufferAttribute(puddleVertices, 3));
  puddleGeo.setIndex(puddleIndices);
  puddleGeo.computeVertexNormals();

  const mainPuddleMesh = new THREE.Mesh(puddleGeo, bloodMat);
  mainPuddleMesh.receiveShadow = true;
  bloodGroup.add(mainPuddleMesh);

  // Secondary irregular outer glossy dark blood puddle layer extending farther into soil
  const outerSegments = 36;
  const outerIndices = [];
  const outerVertices = [];
  outerVertices.push(1.5, 0.372, -0.8);
  for (let i = 0; i < outerSegments; i++) {
    const angle = (i / outerSegments) * Math.PI * 2;
    const oLobe1 = Math.sin(angle * 5 + 1.1) * 5.5;
    const oLobe2 = Math.cos(angle * 8 + 0.3) * 4.0;
    const oLobe3 = Math.sin(angle * 11) * 2.8;
    const r = 19.0 + oLobe1 + oLobe2 + oLobe3; // reaches 14 to 31 units outward
    outerVertices.push(1.5 + Math.cos(angle) * r, 0.372, -0.8 + Math.sin(angle) * r);
  }
  for (let i = 1; i <= outerSegments; i++) {
    const next = (i % outerSegments) + 1;
    outerIndices.push(0, i, next);
  }
  const outerGeo = new THREE.BufferGeometry();
  outerGeo.setAttribute('position', new THREE.Float32BufferAttribute(outerVertices, 3));
  outerGeo.setIndex(outerIndices);
  outerGeo.computeVertexNormals();
  const outerPuddleMesh = new THREE.Mesh(outerGeo, bloodMatAlt);
  outerPuddleMesh.receiveShadow = true;
  bloodGroup.add(outerPuddleMesh);

  // Additional irregular satellite glossy blood splatters & deep pools across root crevices & soil
  const splatCount = 24;
  for (let sp = 0; sp < splatCount; sp++) {
    const sAngle = (sp / splatCount) * Math.PI * 2 + Math.sin(sp * 2.7) * 0.4;
    const sDist = 11.0 + Math.abs(Math.sin(sp * 3.4)) * 14.0; // extends up to 25 units
    const sRadius = 1.0 + Math.abs(Math.cos(sp * 2.1)) * 2.2;
    const sGeo = new THREE.CylinderGeometry(sRadius, sRadius * 1.2, 0.05, 8);
    const sMesh = new THREE.Mesh(sGeo, (sp % 2 === 0 ? bloodMatAlt : bloodMat));
    sMesh.position.set(Math.cos(sAngle) * sDist, 0.373 + (sp % 3) * 0.001, Math.sin(sAngle) * sDist);
    sMesh.rotation.y = sp * 0.8;
    sMesh.receiveShadow = true;
    bloodGroup.add(sMesh);
  }

  return { group: bloodGroup, mat: bloodMat, matAlt: bloodMatAlt };
}

function buildLobbySeveredHand(stumpTopY) {
  const handRoot = new THREE.Group();
  handRoot.name = 'lobbySeveredHand';
  handRoot.position.set(0, stumpTopY, 0);

  const boneMat = new THREE.MeshStandardMaterial({
    color: 0xd8d2c0, // pale bone
    roughness: 0.85,
    metalness: 0.05,
    flatShading: true
  });
  const pinMat = new THREE.MeshStandardMaterial({
    color: 0x332822, // dark rusted metal
    roughness: 0.55,
    metalness: 0.78,
    flatShading: true
  });
  const fleshMat = new THREE.MeshStandardMaterial({
    color: 0x481919, // dark decayed flesh base
    roughness: 0.8,
    flatShading: true
  });
  const skinMat = new THREE.MeshStandardMaterial({
    color: 0x5e705d, // pale decayed greenish-gray
    roughness: 0.82,
    metalness: 0.05,
    flatShading: true
  });
  const clawMat = new THREE.MeshStandardMaterial({
    color: 0x263025, // dark claw nails
    roughness: 0.6,
    metalness: 0.15,
    flatShading: true
  });

  // Two short pale bone stubs
  const boneRadius1 = 0.42;
  const boneRadius2 = 0.36;
  const boneHeight = 2.0;

  const bone1 = new THREE.Mesh(new THREE.CylinderGeometry(boneRadius1 * 0.9, boneRadius1, boneHeight, 5), boneMat);
  bone1.position.set(-0.6, boneHeight * 0.5, 0);
  bone1.castShadow = true;
  handRoot.add(bone1);

  const bone2 = new THREE.Mesh(new THREE.CylinderGeometry(boneRadius2 * 0.9, boneRadius2, boneHeight, 5), boneMat);
  bone2.position.set(0.6, boneHeight * 0.5, 0);
  bone2.castShadow = true;
  handRoot.add(bone2);

  // Tiny dark rusted metal bracket pins at stump surface
  const pin1 = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.7, 0.45), pinMat);
  pin1.position.set(-0.95, 0.35, 0);
  handRoot.add(pin1);

  const pin2 = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.7, 0.45), pinMat);
  pin2.position.set(0.95, 0.35, 0);
  handRoot.add(pin2);

  const pin3 = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.8, 4), pinMat);
  pin3.position.set(0, 0.4, 0.5);
  handRoot.add(pin3);

  // Ragged decayed flesh collar around wrist
  const wristBase = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.2, 0.9, 7), fleshMat);
  wristBase.position.set(0, boneHeight + 0.3, 0);
  handRoot.add(wristBase);

  // Hand sway pivot group
  const handSwayGroup = new THREE.Group();
  handSwayGroup.position.set(0, boneHeight + 0.6, 0);
  handRoot.add(handSwayGroup);

  // Decayed greenish-gray palm
  const palmGeo = new THREE.BoxGeometry(3.3, 3.4, 1.4, 2, 2, 1);
  const pPos = palmGeo.attributes.position;
  for (let i = 0; i < pPos.count; i++) {
    const vx = pPos.getX(i);
    const vy = pPos.getY(i);
    const vz = pPos.getZ(i);
    const indent = (Math.abs(vx) < 1.0 && vy < 1.0) ? -0.25 : 0;
    pPos.setXYZ(i, vx + Math.sin(vy * 2.0) * 0.15, vy, vz + indent);
  }
  palmGeo.computeVertexNormals();
  const palmMesh = new THREE.Mesh(palmGeo, skinMat);
  palmMesh.position.set(0, 1.8, 0);
  palmMesh.castShadow = true;
  handSwayGroup.add(palmMesh);

  // Five crooked claw-like fingers reaching upward
  const fingerData = [
    { name: 'thumb',  x: -1.8, y: 1.0, z: 0.3,  rotZ: 0.55, rotX: -0.3, length: 2.2, numSegs: 2 },
    { name: 'index',  x: -1.1, y: 3.5, z: 0.05, rotZ: 0.12, rotX: -0.35, length: 3.3, numSegs: 3 },
    { name: 'middle', x: -0.3, y: 3.6, z: 0.0,  rotZ: 0.02, rotX: -0.42, length: 3.7, numSegs: 3 },
    { name: 'ring',   x: 0.5,  y: 3.5, z: 0.02, rotZ: -0.10, rotX: -0.38, length: 3.4, numSegs: 3 },
    { name: 'pinky',  x: 1.3,  y: 3.2, z: 0.04, rotZ: -0.25, rotX: -0.48, length: 2.7, numSegs: 3 }
  ];

  const fingerJoints = {};

  fingerData.forEach(fd => {
    const basePivot = new THREE.Group();
    basePivot.position.set(fd.x, fd.y, fd.z);
    basePivot.rotation.z = fd.rotZ;
    basePivot.rotation.x = fd.rotX;
    handSwayGroup.add(basePivot);

    const segLen = fd.length / fd.numSegs;
    let currentParent = basePivot;
    const jointsList = [];

    for (let s = 0; s < fd.numSegs; s++) {
      const taper = 1.0 - (s / fd.numSegs) * 0.45;
      const segGeo = new THREE.CylinderGeometry(0.24 * taper, 0.32 * taper, segLen, 5);
      segGeo.translate(0, segLen * 0.5, 0);
      const segMesh = new THREE.Mesh(segGeo, skinMat);
      segMesh.castShadow = true;
      currentParent.add(segMesh);

      // Claw tip on last segment
      if (s === fd.numSegs - 1) {
        const clawGeo = new THREE.ConeGeometry(0.22 * taper, 0.7, 4);
        clawGeo.translate(0, 0.35, 0);
        const claw = new THREE.Mesh(clawGeo, clawMat);
        claw.position.set(0, segLen, 0);
        claw.rotation.x = -0.3;
        segMesh.add(claw);
      }

      if (s < fd.numSegs - 1) {
        const nextPivot = new THREE.Group();
        nextPivot.position.set(0, segLen, 0);
        nextPivot.rotation.x = -0.22;
        currentParent.add(nextPivot);
        jointsList.push(nextPivot);
        currentParent = nextPivot;
      }
    }

    fingerJoints[fd.name] = {
      base: basePivot,
      subJoints: jointsList,
      baseRotX: fd.rotX,
      baseRotZ: fd.rotZ
    };
  });

  return {
    group: handRoot,
    swayGroup: handSwayGroup,
    fingerJoints
  };
}

function buildLobbyCrawlingWorms(trunkHeight) {
  const wormsRoot = new THREE.Group();
  wormsRoot.name = 'lobbyWorms';

  const wormColors = [
    0xc57d7d, // muted fleshy pink
    0xba6e6e, // fleshy pink
    0xceb89e, // pale beige
    0xc4ad94, // pale beige flesh
    0x5c2222, // dark reddish brown
    0x6b2c28, // dark visceral brown
    0xbf7575, // muted fleshy pink
    0xbda48b, // pale beige
    0x541c1c, // dark reddish brown
    0xb36363, // fleshy pink
    0xc9b099, // pale sickly beige
    0xb56565, // fleshy red-pink
    0x732929, // visceral dark crimson
    0xc2a68d, // pale sickly worm beige
    0xa85858, // dark fleshy pink
    0x592020, // dark visceral brown
    0xba6060, // fleshy pink (ground worm 17)
    0x6e2424  // dark visceral crimson (ground worm 18)
  ];

  // 15 distinct smooth looping paths:
  // 1-4: wrist base around severed hand
  // 5-6: EXACTLY 2 worms on top surface of the middle tree trunk pool
  // 7-9: on upper bloody bark & thorny vines
  // 10-12: 3 worms crawling vertically down-to-up and up-to-down along bloody sides of trunk
  // 13-15: 3 worms crawling across base/roots/soil and burrowing down into & emerging out of floor
  const pathDefs = [
    // 1. Wrist front loop
    [
      new THREE.Vector3(1.8, 8.35, 0.9),
      new THREE.Vector3(0.6, 8.45, 1.9),
      new THREE.Vector3(-1.4, 8.38, 1.4),
      new THREE.Vector3(-1.8, 8.32, 0.4),
      new THREE.Vector3(-0.8, 8.42, -0.6),
      new THREE.Vector3(0.9, 8.36, -0.2)
    ],
    // 2. Wrist back bone loop
    [
      new THREE.Vector3(0.5, 8.60, -1.5),
      new THREE.Vector3(-0.8, 8.70, -1.6),
      new THREE.Vector3(-1.6, 8.45, -0.7),
      new THREE.Vector3(-0.9, 8.38, 0.3),
      new THREE.Vector3(0.8, 8.45, 0.4),
      new THREE.Vector3(1.5, 8.50, -0.6)
    ],
    // 3. Weaving between bone stubs
    [
      new THREE.Vector3(0.0, 8.45, 0.8),
      new THREE.Vector3(-0.7, 8.70, 0.1),
      new THREE.Vector3(-0.1, 8.80, -0.7),
      new THREE.Vector3(0.6, 8.55, -0.1),
      new THREE.Vector3(0.2, 8.35, 0.6)
    ],
    // 4. Around left pin & wrist collar
    [
      new THREE.Vector3(-1.1, 8.35, 1.3),
      new THREE.Vector3(-2.1, 8.32, 0.5),
      new THREE.Vector3(-1.9, 8.45, -0.8),
      new THREE.Vector3(-0.9, 8.38, -0.9),
      new THREE.Vector3(-0.5, 8.32, 0.2)
    ],
    // 5. TOP SURFACE WORM 1: Across bloody pool surface
    [
      new THREE.Vector3(2.6, 8.16, 2.2),
      new THREE.Vector3(4.5, 8.14, 0.8),
      new THREE.Vector3(3.8, 8.16, -2.6),
      new THREE.Vector3(1.2, 8.18, -3.8),
      new THREE.Vector3(-1.8, 8.16, -3.2),
      new THREE.Vector3(-0.6, 8.18, 0.5)
    ],
    // 6. TOP SURFACE WORM 2: Outer perimeter of bloody pool
    [
      new THREE.Vector3(0.0, 8.16, 5.4),
      new THREE.Vector3(-3.5, 8.14, 3.9),
      new THREE.Vector3(-5.2, 8.16, 0.5),
      new THREE.Vector3(-4.2, 8.14, -3.3),
      new THREE.Vector3(0.0, 8.16, -5.2),
      new THREE.Vector3(3.6, 8.14, -3.7),
      new THREE.Vector3(5.1, 8.16, 0.0),
      new THREE.Vector3(3.8, 8.14, 3.7)
    ],
    // 7. Creeping down upper bark along blood streak
    [
      new THREE.Vector3(6.2, 7.6, 0.5),
      new THREE.Vector3(6.3, 6.8, 0.6),
      new THREE.Vector3(6.3, 5.8, 0.3),
      new THREE.Vector3(6.4, 6.2, -0.4),
      new THREE.Vector3(6.3, 7.1, -0.3),
      new THREE.Vector3(6.1, 7.8, 0.0)
    ],
    // 8. Winding along upper thorny vine
    [
      new THREE.Vector3(-2.6, 7.6, 5.6),
      new THREE.Vector3(-3.5, 6.8, 5.3),
      new THREE.Vector3(-4.2, 5.9, 4.8),
      new THREE.Vector3(-3.7, 6.4, 5.4),
      new THREE.Vector3(-3.0, 7.2, 5.7)
    ],
    // 9. Diagonally along upper bark ridge
    [
      new THREE.Vector3(-5.4, 7.6, -3.0),
      new THREE.Vector3(-5.7, 6.7, -3.3),
      new THREE.Vector3(-5.9, 5.8, -3.1),
      new THREE.Vector3(-5.5, 6.3, -2.6),
      new THREE.Vector3(-5.2, 7.2, -2.5)
    ],
    // 10. Vertical worm crawling down-to-up and up-to-down along south bloody trunk side
    [
      new THREE.Vector3(2.4, 0.8, 8.4),
      new THREE.Vector3(2.1, 2.4, 8.0),
      new THREE.Vector3(1.8, 4.4, 7.3),
      new THREE.Vector3(1.5, 6.4, 6.6),
      new THREE.Vector3(1.4, 7.8, 6.0),
      new THREE.Vector3(2.0, 7.9, 5.8),
      new THREE.Vector3(2.4, 6.2, 6.7),
      new THREE.Vector3(2.7, 4.2, 7.4),
      new THREE.Vector3(2.9, 2.2, 8.1),
      new THREE.Vector3(3.0, 0.9, 8.5)
    ],
    // 11. Vertical worm crawling up-to-down and down-to-up along north/northwest bloody trunk side
    [
      new THREE.Vector3(-2.8, 7.8, -5.4),
      new THREE.Vector3(-3.4, 6.2, -5.9),
      new THREE.Vector3(-4.0, 4.2, -6.6),
      new THREE.Vector3(-4.5, 2.4, -7.2),
      new THREE.Vector3(-4.8, 0.8, -7.8),
      new THREE.Vector3(-4.4, 2.0, -7.4),
      new THREE.Vector3(-3.8, 4.0, -6.8),
      new THREE.Vector3(-3.2, 5.8, -6.1),
      new THREE.Vector3(-2.6, 7.4, -5.6)
    ],
    // 12. Vertical worm winding along east bloody bark / vine ridge
    [
      new THREE.Vector3(8.2, 0.9, -1.8),
      new THREE.Vector3(7.8, 2.6, -1.0),
      new THREE.Vector3(7.1, 4.4, 0.4),
      new THREE.Vector3(6.4, 6.2, 1.4),
      new THREE.Vector3(5.9, 7.8, 2.0),
      new THREE.Vector3(6.3, 6.6, 1.2),
      new THREE.Vector3(6.9, 4.8, 0.1),
      new THREE.Vector3(7.5, 3.0, -1.2),
      new THREE.Vector3(8.0, 1.2, -2.0)
    ],
    // 13. Ground burrowing worm crawling across east roots and diving into floor
    [
      new THREE.Vector3(9.5, 0.48, 3.5),
      new THREE.Vector3(12.0, 0.42, 5.0),
      new THREE.Vector3(14.5, 0.38, 7.0),
      new THREE.Vector3(15.2, 0.18, 8.8),   // diving into the floor (floor is at y = 0.35)
      new THREE.Vector3(14.0, -0.45, 10.5), // burrowed underground
      new THREE.Vector3(11.0, -0.55, 9.8),  // tunneling
      new THREE.Vector3(8.5, 0.12, 8.0),    // heading up towards surface
      new THREE.Vector3(8.8, 0.46, 6.2),    // emerging from floor through blood puddle
      new THREE.Vector3(9.0, 0.50, 4.8)
    ],
    // 14. Ground burrowing worm crawling across southwest roots, diving beneath floor
    [
      new THREE.Vector3(-7.5, 0.50, 7.5),
      new THREE.Vector3(-9.8, 0.42, 9.5),
      new THREE.Vector3(-12.0, 0.36, 11.2),
      new THREE.Vector3(-12.8, 0.16, 12.4), // diving beneath floor
      new THREE.Vector3(-11.5, -0.48, 13.5),// burrowed underground
      new THREE.Vector3(-8.8, -0.58, 12.2), // tunneling beneath dirt
      new THREE.Vector3(-6.6, 0.10, 10.4),  // emerging up towards floor
      new THREE.Vector3(-6.8, 0.46, 8.8),   // resurfacing into dark crimson blood puddle
      new THREE.Vector3(-7.2, 0.52, 7.8)
    ],
    // 15. Ground burrowing worm crawling across northwest dark soil & blood puddles
    [
      new THREE.Vector3(-8.5, 0.46, -7.8),
      new THREE.Vector3(-11.2, 0.42, -9.8),
      new THREE.Vector3(-13.8, 0.38, -12.2),
      new THREE.Vector3(-15.2, 0.16, -13.8), // diving beneath dark soil (floor is at y = 0.35)
      new THREE.Vector3(-13.8, -0.46, -15.5),// burrowed underground
      new THREE.Vector3(-10.5, -0.56, -14.2),// tunneling under soil
      new THREE.Vector3(-8.0, 0.12, -11.5),  // emerging up towards floor
      new THREE.Vector3(-7.4, 0.46, -9.5),   // resurfacing into dark crimson blood puddle
      new THREE.Vector3(-7.8, 0.50, -8.2)
    ]
  ];

  const worms = [];
  const numSegments = 7; // 6-8 segments per worm

  for (let w = 0; w < pathDefs.length; w++) {
    const curve = new THREE.CatmullRomCurve3(pathDefs[w], true, 'centripetal', 0.5);
    const color = wormColors[w % wormColors.length];
    const wormMat = new THREE.MeshStandardMaterial({
      color: color,
      roughness: 0.35, // moist worm skin sheen
      metalness: 0.08,
      flatShading: true
    });

    const wormGroup = new THREE.Group();
    wormsRoot.add(wormGroup);

    const segments = [];
    for (let s = 0; s < numSegments; s++) {
      let baseR = 0.32;
      if (s === 0) baseR = 0.26;
      else if (s === numSegments - 1) baseR = 0.18;
      else if (s === 1 || s === 2) baseR = 0.35;

      const segGeo = new THREE.SphereGeometry(baseR, 5, 4);
      const segMesh = new THREE.Mesh(segGeo, wormMat);
      segMesh.castShadow = true;
      wormGroup.add(segMesh);
      segments.push({ mesh: segMesh, baseR });
    }

    worms.push({
      curve,
      segments,
      progress: Math.random(),
      speed: 0.022 + Math.random() * 0.024,
      waveSpeed: 3.8 + Math.random() * 1.8,
      waveFreq: 0.85 + Math.random() * 0.3,
      wriggleSpeed: 4.2 + Math.random() * 2.5,
      wrigglePhase: Math.random() * Math.PI * 2,
      wriggleAmp: 0.08 + Math.random() * 0.06
    });
  }

  return { root: wormsRoot, list: worms };
}

function updateLobbyTreeHandModel(dt) {
  // Pause worm/hand animation loop whenever player leaves lobby and enters active match (costs zero FPS in-game)
  if (!isPlayerInLobbyArea()) return;
  if (!lobbyComputerGroup) return;

  const time = performance.now() * 0.001;
  const handTime = performance.now() * 0.0005;

  // Check if host is within interaction range (where "Press [F] to Customize Match Settings" triggers)
  let hostInProximity = Boolean(hasJoined && myIsHost && Math.hypot(localX - LOBBY_COMPUTER_X, localZ - LOBBY_COMPUTER_Z) <= LOBBY_COMPUTER_INTERACT_DISTANCE);
  if (!hostInProximity && players) {
    for (const pid in players) {
      const pl = players[pid];
      if (pl && pl.isHost && pl.x !== undefined && pl.z !== undefined) {
        if (Math.hypot(pl.x - LOBBY_COMPUTER_X, pl.z - LOBBY_COMPUTER_Z) <= LOBBY_COMPUTER_INTERACT_DISTANCE) {
          hostInProximity = true;
          break;
        }
      }
    }
  }

  // Fast hand reaction: suddenly snap into fast frantic movement, smoothly return to slow idle
  if (hostInProximity) {
    lobbyHandAgitation = Math.min(1.0, lobbyHandAgitation + dt * 16.0); // fast snap
  } else {
    lobbyHandAgitation = Math.max(0.0, lobbyHandAgitation - dt * 2.4); // smooth return
  }

  // 1. Severed hand animation: slow eerie idle vs fast frantic reaction when host approaches
  if (lobbyHandState) {
    const { swayGroup, fingerJoints } = lobbyHandState;
    if (swayGroup) {
      // Idle slow sway
      const idleZ = Math.sin(handTime * 0.65) * 0.038;
      const idleX = Math.cos(handTime * 0.48) * 0.032;
      // Frantic erratic wrist jerks (slowed down ~50% for tense, creepy unnatural movement)
      const jerkZ = Math.sin(handTime * 5.8) * 0.18 + Math.sin(handTime * 12.2) * 0.11 + (Math.sin(handTime * 17.5) > 0.5 ? 0.15 : -0.08);
      const jerkX = Math.cos(handTime * 4.9) * 0.16 + Math.cos(handTime * 10.8) * 0.10 + (Math.cos(handTime * 15.5) > 0.5 ? -0.14 : 0.06);
      const jerkY = Math.sin(handTime * 6.6) * 0.16 + (Math.sin(handTime * 14.0) > 0.6 ? 0.10 : -0.10);

      swayGroup.rotation.z = idleZ * (1 - lobbyHandAgitation) + jerkZ * lobbyHandAgitation;
      swayGroup.rotation.x = idleX * (1 - lobbyHandAgitation) + jerkX * lobbyHandAgitation;
      swayGroup.rotation.y = jerkY * lobbyHandAgitation;
    }
    if (fingerJoints) {
      const fj = fingerJoints;
      const ag = lobbyHandAgitation;

      // Index finger
      if (fj.index) {
        const idleRotX = fj.index.baseRotX + Math.sin(handTime * 0.98) * 0.07 + (Math.sin(handTime * 2.8) > 0.86 ? 0.09 : 0);
        const franticRotX = fj.index.baseRotX - 0.55 + Math.sin(handTime * 9.5) * 0.42 + Math.cos(handTime * 18.5) * 0.22;
        const franticRotZ = fj.index.baseRotZ + Math.sin(handTime * 13.0) * 0.15;
        fj.index.base.rotation.x = idleRotX * (1 - ag) + franticRotX * ag;
        fj.index.base.rotation.z = fj.index.baseRotZ * (1 - ag) + franticRotZ * ag;
        if (fj.index.subJoints) {
          fj.index.subJoints.forEach((j, idx) => {
            const idleSub = -0.22;
            const franticSub = -0.58 + Math.sin(handTime * 10.0 + idx * 1.2) * 0.45;
            j.rotation.x = idleSub * (1 - ag) + franticSub * ag;
          });
        }
      }

      // Middle finger
      if (fj.middle) {
        const idleRotX = fj.middle.baseRotX + Math.cos(handTime * 0.82) * 0.06;
        const franticRotX = fj.middle.baseRotX - 0.60 + Math.cos(handTime * 8.8) * 0.45 + Math.sin(handTime * 16.5) * 0.20;
        fj.middle.base.rotation.x = idleRotX * (1 - ag) + franticRotX * ag;
        if (fj.middle.subJoints) {
          fj.middle.subJoints.forEach((j, idx) => {
            const idleSub = -0.22;
            const franticSub = -0.62 + Math.cos(handTime * 9.0 + idx * 1.1) * 0.46;
            j.rotation.x = idleSub * (1 - ag) + franticSub * ag;
          });
        }
      }

      // Ring finger
      if (fj.ring) {
        const idleRotX = fj.ring.baseRotX + Math.sin(handTime * 1.12 + 1.2) * 0.08;
        const franticRotX = fj.ring.baseRotX - 0.58 + Math.sin(handTime * 10.5 + 1.2) * 0.44 + Math.cos(handTime * 20.5) * 0.18;
        fj.ring.base.rotation.x = idleRotX * (1 - ag) + franticRotX * ag;
        if (fj.ring.subJoints) {
          fj.ring.subJoints.forEach((j, idx) => {
            const idleSub = -0.22;
            const franticSub = -0.56 + Math.sin(handTime * 11.0 + idx * 1.3) * 0.44;
            j.rotation.x = idleSub * (1 - ag) + franticSub * ag;
          });
        }
      }

      // Pinky finger
      if (fj.pinky) {
        const idleRotX = fj.pinky.baseRotX + Math.sin(handTime * 1.42) * 0.09 + (Math.cos(handTime * 3.1) > 0.84 ? 0.11 : 0);
        const franticRotX = fj.pinky.baseRotX - 0.52 + Math.cos(handTime * 11.5) * 0.48 + (Math.sin(handTime * 22.5) > 0.4 ? 0.25 : -0.15);
        fj.pinky.base.rotation.x = idleRotX * (1 - ag) + franticRotX * ag;
        if (fj.pinky.subJoints) {
          fj.pinky.subJoints.forEach((j, idx) => {
            const idleSub = -0.22;
            const franticSub = -0.54 + Math.cos(handTime * 12.0 + idx * 1.2) * 0.42;
            j.rotation.x = idleSub * (1 - ag) + franticSub * ag;
          });
        }
      }

      // Thumb
      if (fj.thumb) {
        const idleRotZ = fj.thumb.baseRotZ + Math.sin(handTime * 0.71) * 0.06;
        const franticRotZ = fj.thumb.baseRotZ + Math.sin(handTime * 7.5) * 0.35;
        const franticRotX = fj.thumb.baseRotX - 0.40 + Math.cos(handTime * 9.0) * 0.32;
        fj.thumb.base.rotation.z = idleRotZ * (1 - ag) + franticRotZ * ag;
        fj.thumb.base.rotation.x = fj.thumb.baseRotX * (1 - ag) + franticRotX * ag;
        if (fj.thumb.subJoints) {
          fj.thumb.subJoints.forEach((j, idx) => {
            const idleSub = -0.22;
            const franticSub = -0.50 + Math.sin(handTime * 8.0 + idx * 1.1) * 0.38;
            j.rotation.x = idleSub * (1 - ag) + franticSub * ag;
          });
        }
      }
    }
  }

  // 2. Realistic crawling worms (Peristaltic compression/extension + sinusoidal wriggling)
  if (lobbyWormsList && lobbyWormsList.length > 0) {
    const upVector = new THREE.Vector3(0, 1, 0);
    const lateralVec = new THREE.Vector3();

    for (let w = 0; w < lobbyWormsList.length; w++) {
      const worm = lobbyWormsList[w];
      worm.progress = (worm.progress + dt * worm.speed) % 1.0;

      const segCount = worm.segments.length;
      for (let s = 0; s < segCount; s++) {
        const wave = Math.sin(time * worm.waveSpeed - s * worm.waveFreq);

        const segOffset = s * 0.026 - wave * 0.007;
        const u = ((worm.progress - segOffset) % 1.0 + 1.0) % 1.0;

        const pt = worm.curve.getPointAt(u);
        const tangent = worm.curve.getTangentAt(u).normalize();

        const wriggle = Math.sin(time * worm.wriggleSpeed + s * 0.6 + worm.wrigglePhase) * worm.wriggleAmp;
        lateralVec.crossVectors(tangent, upVector).normalize();
        if (lateralVec.lengthSq() < 0.01) lateralVec.set(1, 0, 0);
        pt.addScaledVector(lateralVec, wriggle);

        const seg = worm.segments[s];
        seg.mesh.position.copy(pt);

        const thickness = (1.0 + 0.38 * wave);
        const lengthScale = (1.0 - 0.22 * wave);
        seg.mesh.scale.set(thickness, thickness, lengthScale);
        seg.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), tangent);
      }
    }
  }

  // 3. Hover highlight pulse & wet blood sheen
  if (lobbyBloodMat) {
    if (lobbyModelHovered) {
      const pulse = 0.5 + 0.5 * Math.sin(time * 5.0);
      lobbyBloodMat.emissive.setHex(0x7a0808);
      lobbyBloodMat.emissiveIntensity = 0.6 + 0.4 * pulse;
      if (lobbyGlowLight) lobbyGlowLight.intensity = 150 + 60 * pulse;
    } else {
      lobbyBloodMat.emissive.setHex(0x180202);
      lobbyBloodMat.emissiveIntensity = 0.28;
      if (lobbyGlowLight) lobbyGlowLight.intensity = 85;
    }
  }
}

function createGraveyardStoneTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  // Base weathered dark-gray stone (#25282a)
  ctx.fillStyle = '#25282a';
  ctx.fillRect(0, 0, 512, 512);

  // Irregular stone blocks
  const rows = 8;
  const rowH = 512 / rows;
  for (let r = 0; r < rows; r++) {
    const y = r * rowH;
    const isOdd = (r % 2 === 1);
    const cols = isOdd ? 5 : 6;
    const colW = 512 / cols;
    const xOffset = isOdd ? -colW * 0.45 : 0;

    for (let c = -1; c <= cols; c++) {
      const x = c * colW + xOffset;
      const shade = 36 + Math.floor(Math.random() * 18);
      ctx.fillStyle = `rgb(${shade}, ${shade + 1}, ${shade + 2})`;
      ctx.fillRect(x + 2, y + 2, colW - 4, rowH - 4);

      // Internal stone stippling
      for (let s = 0; s < 6; s++) {
        const sx = x + 4 + Math.random() * (colW - 10);
        const sy = y + 4 + Math.random() * (rowH - 10);
        const sShade = shade + (Math.random() - 0.5) * 14;
        ctx.fillStyle = `rgb(${sShade}, ${sShade}, ${sShade})`;
        ctx.beginPath();
        ctx.arc(sx, sy, 2 + Math.random() * 6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Dark weathered mortar seams
  ctx.strokeStyle = '#151718';
  ctx.lineWidth = 2.5;
  for (let r = 0; r <= rows; r++) {
    const y = r * rowH;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(512, y);
    ctx.stroke();
  }

  // Subtle mossy cracks creeping along mortar and stone face
  const mossColors = ['rgba(35, 52, 28, 0.65)', 'rgba(25, 40, 20, 0.55)', 'rgba(48, 65, 35, 0.45)'];
  for (let m = 0; m < 40; m++) {
    ctx.strokeStyle = mossColors[m % mossColors.length];
    ctx.lineWidth = 1.2 + Math.random() * 2.2;
    ctx.beginPath();
    let mx = Math.random() * 512;
    let my = Math.random() * 512;
    ctx.moveTo(mx, my);
    for (let step = 0; step < 5; step++) {
      mx += (Math.random() - 0.5) * 26;
      my += (Math.random() - 0.3) * 18;
      ctx.lineTo(mx, my);
    }
    ctx.stroke();
  }

  // Weathered pitted stone grain
  const imgData = ctx.getImageData(0, 0, 512, 512);
  const data = imgData.data;
  for (let i = 0; i < data.length; i += 4) {
    const noise = (Math.random() - 0.5) * 18;
    data[i] = Math.max(0, Math.min(255, data[i] + noise));
    data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + noise));
    data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + noise));
  }
  ctx.putImageData(imgData, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(8, 2);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function createLobbyDarkSoilTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');

  // Dark dry matte earthy base (#1e1814 - #28211b)
  ctx.fillStyle = '#211a15';
  ctx.fillRect(0, 0, 1024, 1024);

  // Subtle organic mottled soil patches
  const patches = [
    { fill: '#1e1814', count: 500, rMin: 12, rMax: 48 },
    { fill: '#28211b', count: 420, rMin: 10, rMax: 36 },
    { fill: '#191410', count: 350, rMin: 18, rMax: 54 },
    { fill: '#241c17', count: 380, rMin: 8, rMax: 28 }
  ];

  patches.forEach(({ fill, count, rMin, rMax }) => {
    ctx.fillStyle = fill;
    for (let i = 0; i < count; i++) {
      const px = Math.random() * 1024;
      const py = Math.random() * 1024;
      const r = rMin + Math.random() * (rMax - rMin);
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
    }
  });

  // Fine soil grit / grain
  const imgData = ctx.getImageData(0, 0, 1024, 1024);
  const data = imgData.data;
  for (let i = 0; i < data.length; i += 4) {
    const grain = (Math.random() - 0.5) * 16;
    data[i]     = Math.max(0, Math.min(255, data[i] + grain));
    data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + grain * 0.85));
    data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + grain * 0.7));
  }
  ctx.putImageData(imgData, 0, 0);

  // Paint faint weathered pale-ash ritual circle directly onto soil canvas connecting the 6 fire pits at radius 55
  // Canvas is 1024x1024 mapped across 400x400 floor plane (scale = 1024 / 400 = 2.56 px per unit)
  const centerPx = 512;
  const ritualRadiusPx = 55 * (1024 / 400); // 140.8 px

  ctx.save();
  // 1. Broad outer pale-ash haze
  ctx.beginPath();
  ctx.arc(centerPx, centerPx, ritualRadiusPx, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(180, 175, 168, 0.08)';
  ctx.lineWidth = 14;
  ctx.stroke();

  // 2. Weathered broken pale-ash ritual ring line
  ctx.beginPath();
  ctx.arc(centerPx, centerPx, ritualRadiusPx, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(195, 190, 182, 0.28)';
  ctx.lineWidth = 3.5;
  ctx.setLineDash([14, 5, 4, 6]);
  ctx.stroke();
  ctx.setLineDash([]);

  // 3. Inner faint concentric ritual boundary
  ctx.beginPath();
  ctx.arc(centerPx, centerPx, ritualRadiusPx - 8, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(175, 170, 162, 0.14)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 4. Weathered radial ash tick marks along circle
  const tickCount = 36;
  ctx.strokeStyle = 'rgba(190, 185, 178, 0.22)';
  ctx.lineWidth = 2.0;
  for (let t = 0; t < tickCount; t++) {
    const ang = (t / tickCount) * Math.PI * 2;
    const innerR = ritualRadiusPx - (t % 3 === 0 ? 8 : 4);
    const outerR = ritualRadiusPx + (t % 3 === 0 ? 8 : 4);
    ctx.beginPath();
    ctx.moveTo(centerPx + Math.cos(ang) * innerR, centerPx + Math.sin(ang) * innerR);
    ctx.lineTo(centerPx + Math.cos(ang) * outerR, centerPx + Math.sin(ang) * outerR);
    ctx.stroke();
  }

  // 5. Ash speckles & stippling around ritual perimeter
  ctx.fillStyle = 'rgba(185, 180, 172, 0.22)';
  for (let sp = 0; sp < 120; sp++) {
    const spAng = Math.random() * Math.PI * 2;
    const spDist = ritualRadiusPx + (Math.random() - 0.5) * 16;
    const spR = 1.0 + Math.random() * 2.2;
    ctx.beginPath();
    ctx.arc(centerPx + Math.cos(spAng) * spDist, centerPx + Math.sin(spAng) * spDist, spR, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.repeat.set(1, 1);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function mergeBufferGeometries(geometries) {
  let totalVertices = 0;
  let totalIndices = 0;
  for (const g of geometries) {
    if (!g || !g.attributes || !g.attributes.position) continue;
    totalVertices += g.attributes.position.count;
    if (g.index) totalIndices += g.index.count;
  }
  const posArray = new Float32Array(totalVertices * 3);
  const normArray = new Float32Array(totalVertices * 3);
  const uvArray = new Float32Array(totalVertices * 2);
  const indexArray = totalIndices > 0 ? (totalVertices > 65535 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices)) : null;

  let vertexOffset = 0;
  let indexOffset = 0;

  for (const g of geometries) {
    if (!g || !g.attributes || !g.attributes.position) continue;
    const pos = g.attributes.position;
    const norm = g.attributes.normal;
    const uv = g.attributes.uv;
    const count = pos.count;

    posArray.set(pos.array, vertexOffset * 3);
    if (norm) normArray.set(norm.array, vertexOffset * 3);
    if (uv) uvArray.set(uv.array, vertexOffset * 2);

    if (g.index && indexArray) {
      const idx = g.index;
      for (let i = 0; i < idx.count; i++) {
        indexArray[indexOffset + i] = idx.getX(i) + vertexOffset;
      }
      indexOffset += idx.count;
    }

    vertexOffset += count;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(posArray, 3));
  if (normArray.length > 0) merged.setAttribute('normal', new THREE.BufferAttribute(normArray, 3));
  if (uvArray.length > 0) merged.setAttribute('uv', new THREE.BufferAttribute(uvArray, 2));
  if (indexArray) merged.setIndex(new THREE.BufferAttribute(indexArray, 1));
  return merged;
}

let torchGlowTextureCache = null;
function getTorchGlowTexture() {
  if (torchGlowTextureCache) return torchGlowTextureCache;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255, 180, 70, 0.95)');
  grad.addColorStop(0.35, 'rgba(255, 110, 25, 0.50)');
  grad.addColorStop(0.7, 'rgba(200, 50, 10, 0.15)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  torchGlowTextureCache = new THREE.CanvasTexture(canvas);
  return torchGlowTextureCache;
}

function buildLobbyGraveyardWalls(group, cx, cz) {
  const stoneTex = createGraveyardStoneTexture();
  const stoneMat = new THREE.MeshStandardMaterial({
    color: 0x303336,
    map: stoneTex,
    roughness: 0.94,
    metalness: 0.05,
    flatShading: true
  });

  const ironMat = new THREE.MeshStandardMaterial({
    color: 0x161616,
    roughness: 0.86,
    metalness: 0.82,
    flatShading: true
  });

  const deadTreeMat = new THREE.MeshStandardMaterial({
    color: 0x131111,
    roughness: 0.96,
    metalness: 0.04,
    flatShading: true
  });

  const wallGeos = [];

  // 1. Crumbled weathered stone wall segments (4 walls around perimeter, keeping exact outer lobby bounds 400x400)
  // Length 376, thickness 8, base height 15 with jagged crumbled top edges
  const wallDefs = [
    { len: 376, x: cx, z: cz - 196, rotY: 0 },
    { len: 376, x: cx, z: cz + 196, rotY: 0 },
    { len: 376, x: cx - 196, z: cz, rotY: Math.PI / 2 },
    { len: 376, x: cx + 196, z: cz, rotY: Math.PI / 2 }
  ];

  wallDefs.forEach(wd => {
    const wGeo = new THREE.BoxGeometry(wd.len, 15, 8, 32, 3, 1);
    wGeo.translate(0, 7.5, 0);

    const pos = wGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vy = pos.getY(i);
      if (vy > 8.0) {
        const vx = pos.getX(i);
        const noise = Math.sin(vx * 0.14) * 2.2 + Math.cos(vx * 0.28) * 1.4;
        const gap = (Math.sin(vx * 0.06 + 1.2) < -0.55) ? -3.5 : 0;
        pos.setY(i, Math.max(8.0, vy + noise + gap));
      }
    }
    wGeo.computeVertexNormals();

    const m4 = new THREE.Matrix4();
    m4.makeRotationY(wd.rotY);
    m4.setPosition(wd.x, 0, wd.z);
    wGeo.applyMatrix4(m4);
    wallGeos.push(wGeo);
  });

  // 2. Gnarled stone corner pillars (4 corners at [cx ± 194, cz ± 194])
  const pillarCoords = [
    [cx - 194, cz - 194],
    [cx + 194, cz - 194],
    [cx + 194, cz + 194],
    [cx - 194, cz + 194]
  ];

  pillarCoords.forEach(([px, pz]) => {
    const pillarBase = new THREE.BoxGeometry(16, 25, 16, 2, 4, 2);
    pillarBase.translate(0, 12.5, 0);
    // Bevel & gnarled corner stone noise
    const pos = pillarBase.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const cornerNoise = Math.sin(vy * 0.45 + vx) * 0.6;
      pos.setXYZ(i, vx + cornerNoise, vy, vz + cornerNoise);
    }
    pillarBase.computeVertexNormals();
    pillarBase.translate(px, 0, pz);
    wallGeos.push(pillarBase);

    // Weathered cap stone
    const capGeo = new THREE.BoxGeometry(18.5, 2.5, 18.5);
    capGeo.translate(px, 25.5, pz);
    wallGeos.push(capGeo);
  });

  // 3. Merged stone wall mesh (Single draw call for entire stone perimeter)
  const mergedWallGeo = mergeBufferGeometries(wallGeos);
  const wallMesh = new THREE.Mesh(mergedWallGeo, stoneMat);
  wallMesh.castShadow = true;
  wallMesh.receiveShadow = true;
  group.add(wallMesh);

  // 4. Dark thorny vines climbing up from soil along walls & corner pillars
  const vineMat = new THREE.MeshStandardMaterial({
    color: 0x222716, // dark dead thorny vine
    roughness: 0.90,
    metalness: 0.08,
    flatShading: true
  });
  const vineGroup = new THREE.Group();
  vineGroup.name = 'lobbyWallVines';
  pillarCoords.forEach(([px, pz], pIdx) => {
    const numPts = 10;
    const pts = [];
    const baseAng = pIdx * (Math.PI / 2) + 0.4;
    for (let p = 0; p < numPts; p++) {
      const t = p / (numPts - 1);
      const vy = 0.35 + t * 18.0;
      const r = 8.5 + Math.sin(t * 8.0) * 0.4;
      const a = baseAng + Math.sin(t * 5.0) * 0.8;
      pts.push(new THREE.Vector3(px + Math.cos(a) * r, vy, pz + Math.sin(a) * r));
    }
    const vineCurve = new THREE.CatmullRomCurve3(pts);
    const vineGeo = new THREE.TubeGeometry(vineCurve, 12, 0.35, 4, false);
    const vMesh = new THREE.Mesh(vineGeo, vineMat);
    vMesh.castShadow = true;
    vineGroup.add(vMesh);
  });
  group.add(vineGroup);

  // 5. Rusted black iron horizontal fence rails along stone wall tops
  const railGeos = [];
  wallDefs.forEach(wd => {
    // Lower rail at y = 14.5, upper rail at y = 20.5
    [14.5, 20.5].forEach(ry => {
      const rGeo = new THREE.BoxGeometry(wd.len, 0.7, 0.7);
      rGeo.translate(0, ry, 0);
      const m4 = new THREE.Matrix4();
      m4.makeRotationY(wd.rotY);
      m4.setPosition(wd.x, 0, wd.z);
      rGeo.applyMatrix4(m4);
      railGeos.push(rGeo);
    });
  });
  const mergedRailGeo = mergeBufferGeometries(railGeos);
  const railMesh = new THREE.Mesh(mergedRailGeo, ironMat);
  railMesh.castShadow = true;
  group.add(railMesh);

  // 6. Bent, rusted black iron fence spikes batched with THREE.InstancedMesh (1 Draw Call for all ~392 spikes)
  const spikeShaft = new THREE.BoxGeometry(0.35, 7.5, 0.35);
  spikeShaft.translate(0, 3.75, 0);
  const spearHead = new THREE.ConeGeometry(0.65, 3.2, 4);
  spearHead.translate(0, 9.1, 0);
  const spikeGeo = mergeBufferGeometries([spikeShaft, spearHead]);

  const spikesPerSide = 98;
  const totalSpikes = spikesPerSide * 4;
  const spikesMesh = new THREE.InstancedMesh(spikeGeo, ironMat, totalSpikes);
  spikesMesh.castShadow = true;

  const dummy = new THREE.Object3D();
  let spikeIdx = 0;

  for (let side = 0; side < 4; side++) {
    const wd = wallDefs[side];
    const halfLen = wd.len / 2;
    for (let s = 0; s < spikesPerSide; s++) {
      const t = (s / (spikesPerSide - 1)) * 2 - 1;
      const offset = t * (halfLen - 6.0);

      let sx = 0, sz = 0;
      if (side === 0) { sx = cx + offset; sz = cz - 196; }
      else if (side === 1) { sx = cx + offset; sz = cz + 196; }
      else if (side === 2) { sx = cx - 196; sz = cz + offset; }
      else { sx = cx + 196; sz = cz + offset; }

      dummy.position.set(sx, 14.2, sz);

      // Crooked, bent, or missing for authentic worn graveyard aesthetic
      const isMissing = (spikeIdx % 19 === 7);
      const isBroken = (spikeIdx % 11 === 4);
      if (isMissing) {
        dummy.scale.set(0, 0, 0);
      } else if (isBroken) {
        dummy.scale.set(1.0, 0.38, 1.0);
        dummy.rotation.set((Math.sin(spikeIdx * 3.7) * 0.22), wd.rotY, (Math.cos(spikeIdx * 4.3) * 0.18));
      } else {
        dummy.scale.set(1.0, 1.0, 1.0);
        dummy.rotation.set((Math.sin(spikeIdx * 3.7) * 0.12), wd.rotY, (Math.cos(spikeIdx * 4.3) * 0.10));
      }

      dummy.updateMatrix();
      spikesMesh.setMatrixAt(spikeIdx, dummy.matrix);
      spikeIdx++;
    }
  }
  spikesMesh.instanceMatrix.needsUpdate = true;
  group.add(spikesMesh);

  // 7. Dead forest silhouette ring behind the walls (framing the Blood-Red Moon)
  // Low-poly tapered branches batched with THREE.InstancedMesh (no shadows, zero GPU cost)
  const trunkGeo = new THREE.CylinderGeometry(0.75, 2.3, 50, 5, 4);
  trunkGeo.translate(0, 25, 0);
  // Gnarled lean
  const tPos = trunkGeo.attributes.position;
  for (let i = 0; i < tPos.count; i++) {
    const vy = tPos.getY(i);
    tPos.setXYZ(i, tPos.getX(i) + Math.sin(vy * 0.12) * 2.2, vy, tPos.getZ(i) + Math.cos(vy * 0.10) * 1.8);
  }
  trunkGeo.computeVertexNormals();

  // Twisted leafless branches
  const bGeo1 = new THREE.CylinderGeometry(0.2, 0.75, 25, 4);
  bGeo1.translate(0, 12.5, 0);
  bGeo1.rotateZ(0.65);
  bGeo1.translate(8, 38, 0);

  const bGeo2 = new THREE.CylinderGeometry(0.18, 0.65, 22, 4);
  bGeo2.translate(0, 11, 0);
  bGeo2.rotateZ(-0.72);
  bGeo2.translate(-7, 42, 2);

  const bGeo3 = new THREE.CylinderGeometry(0.15, 0.55, 18, 4);
  bGeo3.translate(0, 9, 0);
  bGeo3.rotateX(0.70);
  bGeo3.translate(0, 45, 6);

  const bGeo4 = new THREE.CylinderGeometry(0.12, 0.45, 16, 4);
  bGeo4.translate(0, 8, 0);
  bGeo4.rotateX(-0.65);
  bGeo4.translate(1, 48, -5);

  const deadTreeGeo = mergeBufferGeometries([trunkGeo, bGeo1, bGeo2, bGeo3, bGeo4]);

  const treeCount = 96;
  const deadTreesMesh = new THREE.InstancedMesh(deadTreeGeo, deadTreeMat, treeCount);
  deadTreesMesh.castShadow = false;
  deadTreesMesh.receiveShadow = false;

  for (let k = 0; k < treeCount; k++) {
    const ring = k % 3;
    let baseDist = 222 + Math.abs(Math.sin(k * 3.7)) * 24; // Ring 0: 222-246 units (just behind stone walls)
    if (ring === 1) {
      baseDist = 252 + Math.abs(Math.sin(k * 4.1)) * 36; // Ring 1: 252-288 units (middle depth ring)
    } else if (ring === 2) {
      baseDist = 295 + Math.abs(Math.sin(k * 2.9)) * 55; // Ring 2: 295-350 units (outer ring extending into fog)
    }

    const phi = (k / treeCount) * Math.PI * 2 + (Math.sin(k * 1.7) * 0.12);
    const tx = cx + Math.cos(phi) * baseDist;
    const tz = cz + Math.sin(phi) * baseDist;
    const scale = 0.78 + Math.abs(Math.sin(k * 3.3)) * 0.62; // height ~39 to 70 units with twisted silhouettes

    dummy.position.set(tx, -2.2, tz); // sunk slightly below y = 0 on pitch-black outer ground
    dummy.rotation.set((Math.sin(k * 2.3) * 0.08), (k * 2.39), (Math.cos(k * 3.1) * 0.08));
    dummy.scale.set(scale * (0.92 + Math.sin(k * 1.4) * 0.14), scale, scale * (0.92 + Math.cos(k * 1.8) * 0.14));
    dummy.updateMatrix();
    deadTreesMesh.setMatrixAt(k, dummy.matrix);
  }
  deadTreesMesh.instanceMatrix.needsUpdate = true;
  group.add(deadTreesMesh);

  // 8. Low-poly wooden wall fire torches mounted firmly on the inner, lobby-facing side of stone corner pillars
  const torchWoodMat = new THREE.MeshStandardMaterial({
    color: 0x221811, // charred dark weathered wood
    roughness: 0.94,
    metalness: 0.04,
    flatShading: true
  });
  const torchGlowTex = getTorchGlowTexture();
  const torchGlowMat = new THREE.SpriteMaterial({
    map: torchGlowTex,
    color: 0xffaa44,
    transparent: true,
    opacity: 0.72,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  });

  const flameMatOrange = new THREE.MeshBasicMaterial({ color: 0xff8c00 });
  const flameMatRed = new THREE.MeshBasicMaterial({ color: 0xff3200 });
  const flameMatYellow = new THREE.MeshBasicMaterial({ color: 0xffea33 });

  pillarCoords.forEach(([px, pz], pIdx) => {
    const dirX = Math.sign(cx - px);
    const dirZ = Math.sign(cz - pz);

    // Mount on the inner corner face of the pillar (offset inward toward lobby center)
    // Pillar half-width is 8.0, so mount firmly at 7.8 on the inner side, just above eye height 12.0
    const mountX = px + dirX * 7.8;
    const mountY = 13.8;
    const mountZ = pz + dirZ * 7.8;

    const torchRoot = new THREE.Group();
    torchRoot.position.set(mountX, mountY, mountZ);

    // Aim torch sconce inward toward lobby center (cx, cz)
    const toCenter = Math.atan2(cz - mountZ, cx - mountX);
    torchRoot.rotation.y = -toCenter + Math.PI / 2;

    // Dark iron wall bracket base plate and projecting arm
    const bracketPlate = new THREE.Mesh(new THREE.BoxGeometry(1.6, 2.4, 0.4), ironMat);
    bracketPlate.position.set(0, 0, 0.2);
    torchRoot.add(bracketPlate);

    const bracketArm = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 2.2), ironMat);
    bracketArm.position.set(0, 0, 1.3);
    torchRoot.add(bracketArm);

    const bracketRing = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.4, 0.8, 6), ironMat);
    bracketRing.position.set(0, 0.2, 2.4);
    torchRoot.add(bracketRing);

    // Charred wooden handle angled inward and upward
    const stickGeo = new THREE.CylinderGeometry(0.32, 0.22, 3.8, 5);
    stickGeo.translate(0, 1.9, 0);
    const stick = new THREE.Mesh(stickGeo, torchWoodMat);
    stick.position.set(0, 0, 2.4);
    stick.rotation.x = -0.32; // angle slightly upward/inward
    torchRoot.add(stick);

    // Bright flickering flame made of 3 tiny unlit cones
    const fCone1 = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.8, 5), flameMatOrange);
    fCone1.position.set(0, 3.7, 3.4);
    torchRoot.add(fCone1);
    lobbyFlamesList.push({ mesh: fCone1, baseY: 3.7, speed: 4.2, phase: pIdx * 1.5, bobAmp: 0.12, baseScaleY: 1.0, baseScaleXZ: 1.0 });

    const fCone2 = new THREE.Mesh(new THREE.ConeGeometry(0.38, 1.4, 4), flameMatRed);
    fCone2.position.set(0.12, 3.5, 3.55);
    torchRoot.add(fCone2);
    lobbyFlamesList.push({ mesh: fCone2, baseY: 3.5, speed: 5.1, phase: pIdx * 1.5 + 1.2, bobAmp: 0.10, baseScaleY: 1.0, baseScaleXZ: 1.0 });

    const fCone3 = new THREE.Mesh(new THREE.ConeGeometry(0.24, 1.0, 4), flameMatYellow);
    fCone3.position.set(-0.1, 3.8, 3.25);
    torchRoot.add(fCone3);
    lobbyFlamesList.push({ mesh: fCone3, baseY: 3.8, speed: 6.0, phase: pIdx * 1.5 + 2.4, bobAmp: 0.08, baseScaleY: 1.0, baseScaleXZ: 1.0 });

    // Lightweight soft additive glow sprite
    const glowSprite = new THREE.Sprite(torchGlowMat);
    glowSprite.position.set(0, 3.7, 3.4);
    glowSprite.scale.set(6.5, 6.5, 1.0);
    torchRoot.add(glowSprite);
    lobbyFlamesList.push({ mesh: glowSprite, baseY: 3.7, speed: 4.8, phase: pIdx * 1.5 + 0.6, bobAmp: 0.05, baseScaleY: 6.5, baseScaleXZ: 6.5 });

    group.add(torchRoot);
  });

  // 9. Inside dead trees (3-4 gnarled, leafless low-poly trees rooted inside lobby near corners and graves)
  const insideTreeCount = 4;
  const insideDeadTreesMesh = new THREE.InstancedMesh(deadTreeGeo, deadTreeMat, insideTreeCount);
  insideDeadTreesMesh.castShadow = false;
  insideDeadTreesMesh.receiveShadow = false;

  const insideTreeCoords = [
    { x: cx + 125, z: cz + 120, scale: 0.82, rotY: 0.8 },
    { x: cx + 120, z: cz - 115, scale: 0.78, rotY: 2.1 },
    { x: cx - 120, z: cz - 110, scale: 0.80, rotY: 3.7 },
    { x: cx - 130, z: cz + 115, scale: 0.76, rotY: 5.2 }
  ];

  insideTreeCoords.forEach((tc, idx) => {
    dummy.position.set(tc.x, -1.8, tc.z); // trunk sunk slightly into soil
    dummy.rotation.set(0.04 * Math.sin(idx * 2.5), tc.rotY, 0.04 * Math.cos(idx * 2.1));
    dummy.scale.set(tc.scale, tc.scale, tc.scale);
    dummy.updateMatrix();
    insideDeadTreesMesh.setMatrixAt(idx, dummy.matrix);
  });
  insideDeadTreesMesh.instanceMatrix.needsUpdate = true;
  group.add(insideDeadTreesMesh);

  // 10. Weathered & broken graves (8 low-poly graves spread evenly around all 4 sides, scaled 1.35x-1.5x larger with varied damage)
  const graveSoilMat = new THREE.MeshStandardMaterial({
    color: 0x1d1713,
    roughness: 0.96,
    metalness: 0.02,
    flatShading: true
  });

  const graveStoneGeos = [];
  const graveMoundGeos = [];

  const graveDefs = [
    // 1. North Grave (tall weathered arch tombstone with cracked edge)
    { type: 'arch', x: cx + 30, z: cz - 130, rotY: 0.15, tiltX: 0.08, tiltZ: -0.06, moundDirZ: 1 },
    // 2. South Grave (tall weathered stone cross, slight lean)
    { type: 'cross', x: cx - 25, z: cz + 135, rotY: -0.20, tiltX: -0.10, tiltZ: 0.08, moundDirZ: -1 },
    // 3. East Grave (weathered chipped slab tombstone)
    { type: 'chipped', x: cx + 140, z: cz + 20, rotY: -1.45, tiltX: 0.06, tiltZ: 0.10, moundDirX: -1 },
    // 4. West Grave (heavily broken cross: snapped cross arm, tilted sharply)
    { type: 'brokenCross', x: cx - 135, z: cz + 30, rotY: 1.35, tiltX: 0.14, tiltZ: -0.20, moundDirX: 1 },
    // 5. North-West Grave (heavily broken snapped slab with crumbled stone chunks on soil)
    { type: 'snapped', x: cx - 80, z: cz - 130, rotY: 0.35, tiltX: -0.16, tiltZ: 0.18, moundDirZ: 1 },
    // 6. North-East Grave (tall weathered stone cross with cracked edges)
    { type: 'cross', x: cx + 75, z: cz - 120, rotY: 0.25, tiltX: 0.07, tiltZ: 0.05, moundDirZ: 1 },
    // 7. South-East Grave (heavily broken slab with jagged diagonal break & rubble chunks)
    { type: 'diagonalBreak', x: cx + 60, z: cz + 130, rotY: -0.30, tiltX: 0.18, tiltZ: -0.15, moundDirZ: -1 },
    // 8. East-North Grave (tall weathered arch tombstone with cracked beveled edge)
    { type: 'arch', x: cx + 125, z: cz - 45, rotY: -1.60, tiltX: -0.06, tiltZ: 0.08, moundDirX: -1 }
  ];

  graveDefs.forEach(gd => {
    let headstoneGeo;
    if (gd.type === 'cross') {
      // Tall weathered stone cross (~1.4x scale: height ~8.0, cross bar ~4.5)
      const vShaft = new THREE.BoxGeometry(1.05, 8.0, 1.0);
      vShaft.translate(0, 4.0, 0);
      const hBar = new THREE.BoxGeometry(4.5, 1.05, 1.0);
      hBar.translate(0, 5.7, 0);
      headstoneGeo = mergeBufferGeometries([vShaft, hBar]);
    } else if (gd.type === 'brokenCross') {
      // Heavily broken cross: snapped cross arm, lower vertical shaft, fallen arm chunk on soil
      const vShaft = new THREE.BoxGeometry(1.05, 6.2, 1.0);
      vShaft.translate(0, 3.1, 0);
      const leftArm = new THREE.BoxGeometry(2.0, 1.0, 1.0);
      leftArm.translate(-1.4, 4.4, 0);
      const rightStub = new THREE.BoxGeometry(0.7, 0.9, 0.95);
      rightStub.translate(0.7, 4.35, 0);
      const fallenChunk = new THREE.BoxGeometry(1.4, 0.9, 0.9);
      fallenChunk.rotateZ(0.5);
      fallenChunk.translate(1.5, 0.45, 1.4);
      headstoneGeo = mergeBufferGeometries([vShaft, leftArm, rightStub, fallenChunk]);
    } else if (gd.type === 'arch') {
      // Tall weathered arch tombstone (~1.4x scale: base 4.5x5.8, arch radius 2.25, total height ~8.0)
      const base = new THREE.BoxGeometry(4.5, 5.8, 1.05);
      base.translate(0, 2.9, 0);
      const topArch = new THREE.CylinderGeometry(2.25, 2.25, 1.05, 7, 1, false, 0, Math.PI);
      topArch.rotateZ(Math.PI / 2);
      topArch.rotateX(Math.PI / 2);
      topArch.translate(0, 5.8, 0);
      headstoneGeo = mergeBufferGeometries([base, topArch]);
    } else if (gd.type === 'snapped') {
      // Heavily broken tombstone: snapped top half, jagged broken diagonal edge, crumbled chunks
      const snappedSlab = new THREE.BoxGeometry(4.6, 3.6, 1.05, 3, 2, 1);
      snappedSlab.translate(0, 1.8, 0);
      const pos = snappedSlab.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const vy = pos.getY(i);
        const vx = pos.getX(i);
        if (vy > 2.2) {
          pos.setY(i, vy + Math.sin(vx * 1.6) * 0.7 - (vx > 0.4 ? 1.0 : -0.2));
        }
      }
      snappedSlab.computeVertexNormals();

      const chunk1 = new THREE.BoxGeometry(1.3, 0.8, 0.9);
      chunk1.rotateY(0.4);
      chunk1.rotateZ(0.3);
      chunk1.translate(0.6, 0.5, 2.2);

      const chunk2 = new THREE.BoxGeometry(0.9, 0.7, 0.8);
      chunk2.rotateX(0.5);
      chunk2.translate(-0.8, 0.4, 2.8);

      headstoneGeo = mergeBufferGeometries([snappedSlab, chunk1, chunk2]);
    } else if (gd.type === 'diagonalBreak') {
      // Heavily broken slab: jagged diagonal break across top, sharp tilt, fallen triangular slab chunk
      const diagSlab = new THREE.BoxGeometry(4.6, 6.2, 1.05, 3, 3, 1);
      diagSlab.translate(0, 3.1, 0);
      const pos = diagSlab.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const vy = pos.getY(i);
        const vx = pos.getX(i);
        if (vx > 0 && vy > 2.5) {
          pos.setY(i, Math.max(2.0, vy - (vx + 0.5) * 1.2));
        }
      }
      diagSlab.computeVertexNormals();

      const fallenTop = new THREE.BoxGeometry(2.0, 1.5, 0.95);
      fallenTop.rotateZ(-0.4);
      fallenTop.rotateY(0.3);
      fallenTop.translate(1.4, 0.55, 2.0);

      const smallChunk = new THREE.BoxGeometry(0.8, 0.6, 0.7);
      smallChunk.translate(-0.4, 0.35, 3.2);

      headstoneGeo = mergeBufferGeometries([diagSlab, fallenTop, smallChunk]);
    } else if (gd.type === 'chipped') {
      // Weathered chipped slab tombstone (~1.4x scale)
      const slab = new THREE.BoxGeometry(4.6, 6.6, 1.05, 3, 3, 1);
      slab.translate(0, 3.3, 0);
      const pos = slab.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const vy = pos.getY(i);
        const vx = pos.getX(i);
        if (vy > 5.0 && vx > 1.0) {
          pos.setX(i, vx - 0.9);
          pos.setY(i, vy - 0.8);
        }
      }
      slab.computeVertexNormals();
      headstoneGeo = slab;
    } else {
      const slab = new THREE.BoxGeometry(4.2, 6.8, 1.05);
      slab.translate(0, 3.4, 0);
      headstoneGeo = slab;
    }

    const mHead = new THREE.Matrix4();
    const rotEuler = new THREE.Euler(gd.tiltX || 0, gd.rotY || 0, gd.tiltZ || 0, 'YXZ');
    mHead.makeRotationFromEuler(rotEuler);
    mHead.setPosition(gd.x, 0.1, gd.z);
    headstoneGeo.applyMatrix4(mHead);
    graveStoneGeos.push(headstoneGeo);

    // Raised dark matte soil mound in front (~1.4x larger: 3.4 x 0.95 x 7.3)
    const moundGeo = new THREE.BoxGeometry(3.4, 0.95, 7.3, 2, 2, 4);
    moundGeo.translate(0, 0.475, 0);
    const mPos = moundGeo.attributes.position;
    for (let i = 0; i < mPos.count; i++) {
      const mz = mPos.getZ(i);
      const my = mPos.getY(i);
      const mx = mPos.getX(i);
      const endTaper = Math.max(0.3, 1.0 - (Math.abs(mz) / 3.65) * 0.45);
      mPos.setX(i, mx * endTaper);
      if (my > 0.4) {
        mPos.setY(i, my + (1.0 - (Math.abs(mz) / 3.65) * 0.5) * 0.32);
      }
    }
    moundGeo.computeVertexNormals();

    const mMound = new THREE.Matrix4();
    let mx = gd.x, mz = gd.z;
    if (gd.moundDirZ) mz += gd.moundDirZ * 4.0;
    if (gd.moundDirX) mx += gd.moundDirX * 4.0;
    mMound.makeRotationY(gd.rotY || 0);
    mMound.setPosition(mx, 0.1, mz);
    moundGeo.applyMatrix4(mMound);
    graveMoundGeos.push(moundGeo);
  });

  const mergedGraveStoneGeo = mergeBufferGeometries(graveStoneGeos);
  const graveStoneMesh = new THREE.Mesh(mergedGraveStoneGeo, stoneMat);
  graveStoneMesh.castShadow = true;
  graveStoneMesh.receiveShadow = true;
  group.add(graveStoneMesh);

  const mergedGraveMoundGeo = mergeBufferGeometries(graveMoundGeos);
  const graveMoundMesh = new THREE.Mesh(mergedGraveMoundGeo, graveSoilMat);
  graveMoundMesh.castShadow = true;
  graveMoundMesh.receiveShadow = true;
  group.add(graveMoundMesh);
}

function buildLobbyRitualFirePits(group, cx, cz) {
  // 6 small low-poly stone fire pits forming a circular ritual ground around center stump at radius 55
  // Clear, wide walkway gap on player spawn side (flanked by Fire Pit 6 and Fire Pit 1)
  const pitStoneMat = new THREE.MeshStandardMaterial({
    color: 0x333538,
    roughness: 0.92,
    metalness: 0.08,
    flatShading: true
  });
  const coalMat = new THREE.MeshStandardMaterial({
    color: 0x181514, // dark charred ash & coal
    roughness: 0.95,
    metalness: 0.05,
    flatShading: true
  });

  const flameMatOrange = new THREE.MeshBasicMaterial({ color: 0xff8800 });
  const flameMatRed = new THREE.MeshBasicMaterial({ color: 0xff2800 });
  const flameMatYellow = new THREE.MeshBasicMaterial({ color: 0xffe033 });

  // Walkway gap centered towards spawn side (approx -2.25 rad, ~-129°)
  const walkwayAngle = -2.25;
  const gapWidth = 1.12; // ~64 degrees opening chord ~57 units wide
  const step = (Math.PI * 2 - gapWidth) / 5; // 1.032 rad between other 5 pits

  for (let i = 0; i < 6; i++) {
    const ang = walkwayAngle + (gapWidth * 0.5) + i * step;
    const px = cx + Math.cos(ang) * 55;
    const pz = cz + Math.sin(ang) * 55;

    const pitGroup = new THREE.Group();
    pitGroup.position.set(px, 0.35, pz);

    // Weathered circular stone fire pit basin (8 chunky stone blocks in an octagon)
    const basinGeo = new THREE.CylinderGeometry(3.5, 3.8, 1.4, 8, 1, false);
    basinGeo.translate(0, 0.7, 0);
    const basinMesh = new THREE.Mesh(basinGeo, pitStoneMat);
    basinMesh.castShadow = true;
    basinMesh.receiveShadow = true;
    pitGroup.add(basinMesh);

    // Charred ash & coals bed
    const coalGeo = new THREE.CylinderGeometry(2.3, 2.6, 0.6, 8);
    coalGeo.translate(0, 0.9, 0);
    const coalMesh = new THREE.Mesh(coalGeo, coalMat);
    pitGroup.add(coalMesh);

    // 2-3 unlit flame cones gently bobbing and scaling (zero particle systems)
    const fc1 = new THREE.Mesh(new THREE.ConeGeometry(0.75, 2.4, 5), flameMatOrange);
    fc1.position.set(0, 2.1, 0);
    pitGroup.add(fc1);
    lobbyFlamesList.push({ mesh: fc1, baseY: 2.1, speed: 4.5, phase: i * 1.1, bobAmp: 0.16, baseScaleY: 1.0, baseScaleXZ: 1.0, isRitual: true });

    const fc2 = new THREE.Mesh(new THREE.ConeGeometry(0.52, 1.8, 4), flameMatRed);
    fc2.position.set(0.35, 1.8, 0.25);
    pitGroup.add(fc2);
    lobbyFlamesList.push({ mesh: fc2, baseY: 1.8, speed: 5.4, phase: i * 1.1 + 1.3, bobAmp: 0.14, baseScaleY: 1.0, baseScaleXZ: 1.0, isRitual: true });

    const fc3 = new THREE.Mesh(new THREE.ConeGeometry(0.36, 1.5, 4), flameMatYellow);
    fc3.position.set(-0.3, 2.2, -0.2);
    pitGroup.add(fc3);
    lobbyFlamesList.push({ mesh: fc3, baseY: 2.2, speed: 6.2, phase: i * 1.1 + 2.5, bobAmp: 0.12, baseScaleY: 1.0, baseScaleXZ: 1.0, isRitual: true });

    group.add(pitGroup);
  }

  // ONLY 1 shared, subtle flickering warm-orange PointLight over the center ritual ring
  lobbyRitualLight = new THREE.PointLight(0xff7a22, 75, 160, 1.8);
  lobbyRitualLight.position.set(cx, 4.5, cz);
  lobbyRitualLight.castShadow = false;
  group.add(lobbyRitualLight);
}

function updateLobbyFireFlames(dt) {
  if (!isPlayerInLobbyArea()) return;
  const time = performance.now() * 0.001;

  // Continuously check every frame whether ANY player (local or remote) is inside ritual circle (radius <= 56)
  let playerInRitual = false;
  if (hasJoined && Math.hypot(localX - LOBBY_COMPUTER_X, localZ - LOBBY_COMPUTER_Z) <= 56) {
    playerInRitual = true;
  }
  if (!playerInRitual && players) {
    for (const pid in players) {
      const pl = players[pid];
      if (!pl) continue;
      const pm = playerMeshes[pid];
      const px = pm ? pm.position.x : pl.x;
      const pz = pm ? pm.position.z : pl.z;
      if (px !== undefined && pz !== undefined) {
        if (Math.hypot(px - LOBBY_COMPUTER_X, pz - LOBBY_COMPUTER_Z) <= 56) {
          playerInRitual = true;
          break;
        }
      }
    }
  }

  // Smoothly lerp ritual flare factor: stays at 1.0 continuously while anyone is inside (no timer calm down),
  // and ONLY when ALL players step outside does it smoothly lerp back down to 0.0
  const targetFlare = playerInRitual ? 1.0 : 0.0;
  const flareLerpRate = playerInRitual ? 4.0 : 2.0;
  lobbyRitualFlare += (targetFlare - lobbyRitualFlare) * Math.min(1.0, (dt || 0.016) * flareLerpRate);

  // 1. Bob and scale flame cones across torches and fire pits
  for (let i = 0; i < lobbyFlamesList.length; i++) {
    const f = lobbyFlamesList[i];
    if (f.isRitual) {
      // 6 ritual fire pits: violent, roaring flare surging to ~2.0x-2.4x normal height
      // with rapid, aggressive flickering, pulsing width, and erratic vertical dancing
      const heightMult = 1.0 + lobbyRitualFlare * 1.25; // surges up to ~2.25x normal height
      const livelySpeed = 1.0 + lobbyRitualFlare * 1.85; // rapid aggressive flickering
      const t = time * f.speed * livelySpeed + f.phase;

      // Erratic vertical dancing harmonic noise
      const erraticDance = (Math.sin(t * 3.4) * 0.35 + Math.cos(t * 6.1) * 0.28 + Math.sin(t * 9.7) * 0.18) * lobbyRitualFlare;
      const bob = (Math.sin(t) * f.bobAmp) * (1.0 + lobbyRitualFlare * 0.5) + erraticDance * 0.45;

      // Rapid height flare and aggressive flame tip stretching
      const flameFlickerY = (Math.sin(t * 2.8) * 0.24 + Math.cos(t * 5.3) * 0.18) * (0.20 + lobbyRitualFlare * 0.50);
      const scaleY = f.baseScaleY * heightMult * (1.0 + flameFlickerY);

      // Pulsing width expanding and contracting violently
      const flamePulseXZ = (Math.cos(t * 2.2) * 0.18 + Math.sin(t * 4.7) * 0.14) * (0.15 + lobbyRitualFlare * 0.35);
      const scaleXZ = f.baseScaleXZ * (1.0 + lobbyRitualFlare * 0.40) * (1.0 + flamePulseXZ);

      f.mesh.position.y = f.baseY + bob;
      f.mesh.scale.set(scaleXZ, scaleY, scaleXZ);
    } else {
      // Corner wall torches remain normal
      const t = time * f.speed + f.phase;
      const bob = Math.sin(t) * f.bobAmp;
      const scaleY = f.baseScaleY * (1 + Math.sin(t * 1.6) * 0.22);
      const scaleXZ = f.baseScaleXZ * (1 + Math.cos(t * 1.3) * 0.16);
      f.mesh.position.y = f.baseY + bob;
      if (f.mesh.isSprite) {
        f.mesh.scale.set(scaleXZ, scaleY, 1.0);
      } else {
        f.mesh.scale.set(scaleXZ, scaleY, scaleXZ);
      }
    }
  }

  // 2. Existing 1 shared center ritual PointLight: significantly boosted intensity and range with rapid warm-orange flicker
  if (lobbyRitualLight) {
    const baseIntensity = 75 + lobbyRitualFlare * 175; // calm 75 -> violent roaring ~250
    const targetDistance = 160 + lobbyRitualFlare * 140; // calm 160 -> violent wide reach 300
    const flickerFreq = 1.0 + lobbyRitualFlare * 1.6;
    const flicker = (
      Math.sin(time * 13.8 * flickerFreq) * 16.0 +
      Math.cos(time * 24.7 * flickerFreq) * 12.0 +
      Math.sin(time * 39.2 * flickerFreq) * 8.0
    ) * (1.0 + lobbyRitualFlare * 1.2);

    lobbyRitualLight.intensity = Math.max(35, baseIntensity + flicker);
    lobbyRitualLight.distance = targetDistance;
  }
}

function createLobbyBloodMoon(cx, cz) {
  const moonGroup = new THREE.Group();
  moonGroup.name = 'lobbyBloodMoon';

  // Position high in the lobby night sky, imposing and visible over the centerpiece
  const moonX = cx + 80;
  const moonY = 270;
  const moonZ = cz - 160;
  moonGroup.position.set(moonX, moonY, moonZ);

  // 1. Procedural Blood-Red Moon disk texture (#b81d24 / #d92b2b with subtle eerie dark mare patches)
  const moonCanvas = document.createElement('canvas');
  moonCanvas.width = 512;
  moonCanvas.height = 512;
  const ctx = moonCanvas.getContext('2d');

  // Radial base gradient with #d92b2b core blending to #b81d24 perimeter
  const grad = ctx.createRadialGradient(256, 256, 40, 256, 256, 250);
  grad.addColorStop(0.0, '#ea3b3b');
  grad.addColorStop(0.4, '#d92b2b');
  grad.addColorStop(0.75, '#b81d24');
  grad.addColorStop(0.96, '#8e141a');
  grad.addColorStop(1.0, 'rgba(110, 12, 17, 0.0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(256, 256, 250, 0, Math.PI * 2);
  ctx.fill();

  // Dark crimson lunar maria / crater shapes
  const craters = [
    { x: 190, y: 180, r: 55, color: 'rgba(92, 11, 15, 0.55)' },
    { x: 300, y: 220, r: 70, color: 'rgba(75, 8, 12, 0.50)' },
    { x: 230, y: 310, r: 60, color: 'rgba(88, 10, 14, 0.45)' },
    { x: 340, y: 320, r: 45, color: 'rgba(68, 7, 10, 0.52)' },
    { x: 160, y: 270, r: 40, color: 'rgba(95, 12, 16, 0.48)' },
    { x: 270, y: 150, r: 35, color: 'rgba(110, 15, 20, 0.40)' },
    { x: 220, y: 230, r: 30, color: 'rgba(60, 6, 9, 0.42)' }
  ];

  craters.forEach(c => {
    const cGrad = ctx.createRadialGradient(c.x, c.y, c.r * 0.1, c.x, c.y, c.r);
    cGrad.addColorStop(0.0, c.color);
    cGrad.addColorStop(1.0, 'rgba(184, 29, 36, 0.0)');
    ctx.fillStyle = cGrad;
    ctx.beginPath();
    ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
    ctx.fill();
  });

  const moonTex = new THREE.CanvasTexture(moonCanvas);
  moonTex.colorSpace = THREE.SRGBColorSpace;

  // Moon disc mesh (facing lobby center)
  const moonGeo = new THREE.PlaneGeometry(62, 62);
  const moonMat = new THREE.MeshBasicMaterial({
    map: moonTex,
    transparent: true,
    depthWrite: false
  });
  const moonMesh = new THREE.Mesh(moonGeo, moonMat);
  moonGroup.add(moonMesh);

  // 2. Subtle crimson halo/glow
  const haloCanvas = document.createElement('canvas');
  haloCanvas.width = 512;
  haloCanvas.height = 512;
  const hCtx = haloCanvas.getContext('2d');
  const hGrad = hCtx.createRadialGradient(256, 256, 60, 256, 256, 256);
  hGrad.addColorStop(0.0, 'rgba(217, 43, 43, 0.65)');
  hGrad.addColorStop(0.28, 'rgba(184, 29, 36, 0.38)');
  hGrad.addColorStop(0.55, 'rgba(140, 18, 24, 0.16)');
  hGrad.addColorStop(0.82, 'rgba(100, 10, 15, 0.04)');
  hGrad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  hCtx.fillStyle = hGrad;
  hCtx.fillRect(0, 0, 512, 512);

  const haloTex = new THREE.CanvasTexture(haloCanvas);
  haloTex.colorSpace = THREE.SRGBColorSpace;

  const haloGeo = new THREE.PlaneGeometry(160, 160);
  const haloMat = new THREE.MeshBasicMaterial({
    map: haloTex,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide
  });
  const haloMesh = new THREE.Mesh(haloGeo, haloMat);
  haloMesh.position.set(0, 0, -0.5);
  moonGroup.add(haloMesh);

  // Aim moon and halo towards lobby centerpiece
  moonGroup.lookAt(cx, 8, cz);

  return moonGroup;
}

// ----------------------------------------------------------------------------
// LOBBY RISING SKELETON & ZOMBIE HANDS (Ritual Circle & Grave Mounds)
// ----------------------------------------------------------------------------

function createLobbyRisingHandMesh(isZombie, mats, geos) {
  const root = new THREE.Group();
  root.visible = false;

  const fleshMat = isZombie ? mats.zombieFlesh : mats.bone;
  const jointMat = isZombie ? mats.jointFlesh : mats.bone;
  const clawMat = mats.claw;

  // Forearm cylinder / bones
  const forearmGeo = isZombie ? geos.zombieForearm : geos.skeletonForearm;
  const forearmMesh = new THREE.Mesh(forearmGeo, fleshMat);
  forearmMesh.castShadow = false;
  forearmMesh.receiveShadow = false;
  root.add(forearmMesh);

  // Wrist Group (jitter and sway pivot at top of forearm y = 3.2)
  const wristGroup = new THREE.Group();
  wristGroup.position.set(0, 3.2, 0);
  root.add(wristGroup);

  // Wrist ragged collar
  const collarMesh = new THREE.Mesh(geos.wristCollar, jointMat);
  collarMesh.castShadow = false;
  collarMesh.receiveShadow = false;
  wristGroup.add(collarMesh);

  // Palm
  const palmMesh = new THREE.Mesh(geos.palm, fleshMat);
  palmMesh.position.set(0, 0.22, 0);
  palmMesh.castShadow = false;
  palmMesh.receiveShadow = false;
  wristGroup.add(palmMesh);

  // 4 clawed fingers reaching upward
  const fingerConfigs = [
    { name: 'thumb',  x: -0.44, y: 0.42, z: 0.12,  baseRotZ: 0.45,  baseRotX: -0.22 },
    { name: 'index',  x: -0.26, y: 1.22, z: 0.02,  baseRotZ: 0.08,  baseRotX: -0.32 },
    { name: 'middle', x:  0.02, y: 1.32, z: 0.00,  baseRotZ: 0.00,  baseRotX: -0.30 },
    { name: 'ring',   x:  0.28, y: 1.18, z: -0.04, baseRotZ: -0.12, baseRotX: -0.34 }
  ];

  const fingers = [];
  fingerConfigs.forEach(fc => {
    const fingerBase = new THREE.Group();
    fingerBase.position.set(fc.x, fc.y, fc.z);
    fingerBase.rotation.set(fc.baseRotX, 0, fc.baseRotZ);

    const p1 = new THREE.Mesh(geos.fingerBase, fleshMat);
    p1.castShadow = false;
    p1.receiveShadow = false;
    fingerBase.add(p1);

    const subJoint = new THREE.Group();
    subJoint.position.set(0, 0.65, 0);
    subJoint.rotation.x = -0.25;

    const p2 = new THREE.Mesh(geos.fingerTip, fleshMat);
    p2.castShadow = false;
    p2.receiveShadow = false;
    subJoint.add(p2);

    const claw = new THREE.Mesh(geos.claw, clawMat);
    claw.position.set(0, 0.55, 0);
    claw.rotation.x = -0.2;
    claw.castShadow = false;
    claw.receiveShadow = false;
    subJoint.add(claw);

    fingerBase.add(subJoint);
    wristGroup.add(fingerBase);

    fingers.push({
      joint: fingerBase,
      subJoint: subJoint,
      baseRotX: fc.baseRotX,
      baseRotZ: fc.baseRotZ,
      subBaseRotX: -0.25
    });
  });

  return { root, wristGroup, fingers };
}

function buildLobbyRisingHands(group, cx, cz) {
  lobbyRisingHandsGroup = new THREE.Group();
  lobbyRisingHandsGroup.name = 'lobbyRisingHands';
  lobbyRisingHandsList = [];

  // Shared low-poly materials (rough matte bone & decayed flesh, flatShading: true)
  const boneMat = new THREE.MeshStandardMaterial({
    color: 0xd6cfbd, // pale bone
    roughness: 0.88,
    metalness: 0.05,
    flatShading: true
  });
  const zombieFleshMat = new THREE.MeshStandardMaterial({
    color: 0x546652, // decayed greenish-gray
    roughness: 0.85,
    metalness: 0.04,
    flatShading: true
  });
  const jointFleshMat = new THREE.MeshStandardMaterial({
    color: 0x3d1c1c, // dark necrotic flesh/blood
    roughness: 0.85,
    flatShading: true
  });
  const clawMat = new THREE.MeshStandardMaterial({
    color: 0x222622, // dark claw nails
    roughness: 0.65,
    metalness: 0.15,
    flatShading: true
  });
  const mats = { bone: boneMat, zombieFlesh: zombieFleshMat, jointFlesh: jointFleshMat, claw: clawMat };

  // Shared low-poly geometries (CylinderGeometry, BoxGeometry, ConeGeometry)
  const zombieForearm = new THREE.CylinderGeometry(0.34, 0.46, 3.2, 5);
  zombieForearm.translate(0, 1.6, 0);

  // Skeleton forearm: double bone (radius + ulna)
  const b1 = new THREE.CylinderGeometry(0.14, 0.16, 3.2, 4);
  b1.translate(-0.18, 1.6, 0);
  const b2 = new THREE.CylinderGeometry(0.12, 0.14, 3.2, 4);
  b2.translate(0.18, 1.6, 0);
  const skeletonForearm = mergeBufferGeometries([b1, b2]);

  const wristCollar = new THREE.CylinderGeometry(0.38, 0.44, 0.35, 5);
  wristCollar.translate(0, 0.17, 0);

  const palm = new THREE.BoxGeometry(0.9, 1.0, 0.4);
  palm.translate(0, 0.5, 0);

  const fingerBase = new THREE.BoxGeometry(0.2, 0.65, 0.2);
  fingerBase.translate(0, 0.325, 0);

  const fingerTip = new THREE.BoxGeometry(0.16, 0.55, 0.16);
  fingerTip.translate(0, 0.275, 0);

  const claw = new THREE.ConeGeometry(0.13, 0.45, 4);
  claw.translate(0, 0.225, 0);

  const geos = {
    zombieForearm,
    skeletonForearm,
    wristCollar,
    palm,
    fingerBase,
    fingerTip,
    claw
  };

  // 8 hand definitions: 4 around center ritual circle, 4 from grave mounds
  const handConfigs = [
    // 4 Hands around center ritual circle (radius ~48-51, keeping spawn walkway [-2.81, -1.69] clear)
    {
      isZombie: false, // Pale bone skeleton
      x: cx + Math.cos(-0.85) * 49,
      z: cz + Math.sin(-0.85) * 49,
      baseY: 0.35,
      rotY: -0.85 + Math.PI,
      tiltX: 0.14,
      tiltZ: -0.08,
      staggerDelay: 0.00,
      phase: 0.0
    },
    {
      isZombie: true, // Decayed greenish-gray zombie
      x: cx + Math.cos(0.12) * 51,
      z: cz + Math.sin(0.12) * 51,
      baseY: 0.35,
      rotY: 0.12 + Math.PI,
      tiltX: -0.08,
      tiltZ: 0.16,
      staggerDelay: 0.14,
      phase: 1.6
    },
    {
      isZombie: false, // Pale bone skeleton
      x: cx + Math.cos(1.35) * 48,
      z: cz + Math.sin(1.35) * 48,
      baseY: 0.35,
      rotY: 1.35 + Math.PI,
      tiltX: -0.16,
      tiltZ: -0.06,
      staggerDelay: 0.05,
      phase: 3.2
    },
    {
      isZombie: true, // Decayed greenish-gray zombie
      x: cx + Math.cos(2.45) * 50,
      z: cz + Math.sin(2.45) * 50,
      baseY: 0.35,
      rotY: 2.45 + Math.PI,
      tiltX: 0.10,
      tiltZ: 0.14,
      staggerDelay: 0.22,
      phase: 4.8
    },

    // 4 Hands placed directly inside the raised soil mounds of 4 existing lobby graves (graveDefs)
    // 1. North Grave (arch tombstone at cx+30, cz-130, moundDirZ: 1) -> mound at (cx+30, cz-126)
    {
      isZombie: true, // Decayed greenish-gray zombie
      x: cx + 30,
      z: cz - 126,
      baseY: 0.55,
      rotY: 0.15,
      tiltX: 0.12,
      tiltZ: -0.05,
      staggerDelay: 0.09,
      phase: 0.8
    },
    // 2. South Grave (stone cross at cx-25, cz+135, moundDirZ: -1) -> mound at (cx-25, cz+131)
    {
      isZombie: false, // Pale bone skeleton
      x: cx - 25,
      z: cz + 131,
      baseY: 0.55,
      rotY: -0.20,
      tiltX: -0.14,
      tiltZ: 0.06,
      staggerDelay: 0.31,
      phase: 2.4
    },
    // 3. East Grave (chipped slab at cx+140, cz+20, moundDirX: -1) -> mound at (cx+136, cz+20)
    {
      isZombie: true, // Decayed greenish-gray zombie
      x: cx + 136,
      z: cz + 20,
      baseY: 0.55,
      rotY: -1.45,
      tiltX: 0.06,
      tiltZ: 0.14,
      staggerDelay: 0.18,
      phase: 4.0
    },
    // 4. West Grave (broken cross at cx-135, cz+30, moundDirX: 1) -> mound at (cx-131, cz+30)
    {
      isZombie: false, // Pale bone skeleton
      x: cx - 131,
      z: cz + 30,
      baseY: 0.55,
      rotY: 1.35,
      tiltX: 0.12,
      tiltZ: -0.16,
      staggerDelay: 0.27,
      phase: 5.4
    }
  ];

  handConfigs.forEach(cfg => {
    const hand = createLobbyRisingHandMesh(cfg.isZombie, mats, geos);
    hand.root.position.set(cfg.x, cfg.baseY - 4.2, cfg.z);
    hand.root.rotation.y = cfg.rotY;
    hand.root.visible = false; // Initially buried underground

    lobbyRisingHandsGroup.add(hand.root);

    lobbyRisingHandsList.push({
      root: hand.root,
      wristGroup: hand.wristGroup,
      fingers: hand.fingers,
      baseX: cfg.x,
      baseY: cfg.baseY,
      baseZ: cfg.z,
      rotY: cfg.rotY,
      baseTiltX: cfg.tiltX,
      baseTiltZ: cfg.tiltZ,
      staggerDelay: cfg.staggerDelay,
      delayTimer: 0.0,
      emergeProgress: 0.0,
      phase: cfg.phase
    });
  });

  group.add(lobbyRisingHandsGroup);
}

// ----------------------------------------------------------------------------
// ECHOING LOOPING ZOMBIE ROAR AUDIO (Lobby Only)
// ----------------------------------------------------------------------------

let lobbyZombieRoarBuffer = null;
let lobbyZombieRoarLoadingPromise = null;

function loadLobbyZombieRoarBuffer() {
  if (lobbyZombieRoarBuffer) return Promise.resolve(lobbyZombieRoarBuffer);
  if (lobbyZombieRoarLoadingPromise) return lobbyZombieRoarLoadingPromise;
  const ctx = getAudioContext();
  if (!ctx) return Promise.resolve(null);

  lobbyZombieRoarLoadingPromise = (async () => {
    try {
      let res = await fetch('lobbyZombieRoar.mp3').catch(() => null);
      if (!res || !res.ok) {
        res = await fetch('public/lobbyZombieRoar.mp3').catch(() => null);
      }
      if (!res || !res.ok) {
        res = await fetch('/lobbyZombieRoar.mp3').catch(() => null);
      }
      if (!res || !res.ok) {
        throw new Error('Failed to fetch lobbyZombieRoar.mp3');
      }
      const arrayBuffer = await res.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arrayBuffer);
      lobbyZombieRoarBuffer = decoded;
      return decoded;
    } catch (err) {
      console.warn('[lobby-audio] Failed to load lobbyZombieRoar.mp3:', err);
      return null;
    } finally {
      lobbyZombieRoarLoadingPromise = null;
    }
  })();
  return lobbyZombieRoarLoadingPromise;
}

function getLobbyZombieTargetVolume() {
  let s = (typeof window !== 'undefined' && window.__gameSettings) ? window.__gameSettings : null;
  if (!s) {
    try {
      s = JSON.parse(localStorage.getItem('ghosttown_settings'));
    } catch (e) {}
  }
  const isMuted = Boolean(s && s.muteAll);
  if (isMuted) return 0;
  const master = (s && typeof s.masterVolume === 'number') ? s.masterVolume : 100;
  const masterVolFactor = Math.max(0, Math.min(1, master / 100));
  return 0.45 * masterVolFactor;
}

function playLobbyZombieRoar() {
  if (!isPlayerInLobbyArea()) return;
  if (matchState !== 'waiting' && matchState !== undefined && matchState !== '') return;

  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }

  const targetVol = getLobbyZombieTargetVolume();

  // If already playing:
  if (activeLobbyRoarState) {
    // If it was currently fading out because players momentarily stepped out, reverse and fade back up
    if (activeLobbyRoarState.isFadingOut) {
      if (activeLobbyRoarState.stopTimeout) {
        clearTimeout(activeLobbyRoarState.stopTimeout);
        activeLobbyRoarState.stopTimeout = null;
      }
      activeLobbyRoarState.isFadingOut = false;
      const now = ctx.currentTime;
      const currentGain = Math.max(0.0001, activeLobbyRoarState.masterGain.gain.value);
      activeLobbyRoarState.masterGain.gain.cancelScheduledValues(now);
      activeLobbyRoarState.masterGain.gain.setValueAtTime(currentGain, now);
      activeLobbyRoarState.masterGain.gain.linearRampToValueAtTime(Math.max(0.0001, targetVol), now + 0.6);
    }
    return;
  }

  // Load once if not ready
  if (!lobbyZombieRoarBuffer) {
    loadLobbyZombieRoarBuffer().then(buf => {
      if (buf && isPlayerInLobbyArea() && (matchState === 'waiting' || matchState === undefined || matchState === '')) {
        playLobbyZombieRoar();
      }
    });
    return;
  }

  const now = ctx.currentTime;

  // Master GainNode scaled by masterVolume and muteAll (~0.6s smooth fade in)
  const masterGain = ctx.createGain();
  masterGain.gain.setValueAtTime(0.0001, now);
  masterGain.gain.linearRampToValueAtTime(Math.max(0.0001, targetVol), now + 0.6);

  // AudioBufferSourceNode (loop = true)
  const source = ctx.createBufferSource();
  source.buffer = lobbyZombieRoarBuffer;
  source.loop = true;

  // Connect source to masterGain and dry path to destination
  source.connect(masterGain);
  masterGain.connect(ctx.destination);

  // Graveyard echo chain: parallel tap into DelayNode (0.38s) -> BiquadFilterNode (lowpass, 1400Hz) -> feedback GainNode (0.42) looped back into DelayNode, with wet echo routed to ctx.destination
  const delayNode = ctx.createDelay(2.0);
  delayNode.delayTime.setValueAtTime(0.38, now);

  const filterNode = ctx.createBiquadFilter();
  filterNode.type = 'lowpass';
  filterNode.frequency.setValueAtTime(1400, now);

  const feedbackGain = ctx.createGain();
  feedbackGain.gain.setValueAtTime(0.42, now);

  masterGain.connect(delayNode);
  delayNode.connect(filterNode);
  filterNode.connect(feedbackGain);
  feedbackGain.connect(delayNode);
  filterNode.connect(ctx.destination);

  source.start(now);

  activeLobbyRoarState = {
    ctx,
    source,
    masterGain,
    delayNode,
    filterNode,
    feedbackGain,
    isFadingOut: false,
    stopTimeout: null
  };
}

function stopLobbyZombieRoar() {
  if (!activeLobbyRoarState) return;
  if (activeLobbyRoarState.isFadingOut) return;

  const state = activeLobbyRoarState;
  state.isFadingOut = true;

  const ctx = state.ctx;
  const now = ctx.currentTime;
  const fadeDuration = 1.2;

  if (state.masterGain && state.masterGain.gain) {
    const currentGain = Math.max(0.0001, state.masterGain.gain.value);
    state.masterGain.gain.cancelScheduledValues(now);
    state.masterGain.gain.setValueAtTime(currentGain, now);
    state.masterGain.gain.linearRampToValueAtTime(0.0001, now + fadeDuration);
  }

  state.stopTimeout = setTimeout(() => {
    try {
      if (state.source) {
        state.source.stop();
        state.source.disconnect();
      }
      if (state.masterGain) {
        state.masterGain.disconnect();
      }
    } catch (e) {}

    // Allow echo tail in delay feedback loop to decay naturally (~2.5s) before disconnecting
    setTimeout(() => {
      try {
        if (state.delayNode) state.delayNode.disconnect();
        if (state.filterNode) state.filterNode.disconnect();
        if (state.feedbackGain) state.feedbackGain.disconnect();
      } catch (e) {}
    }, 2500);

    if (activeLobbyRoarState === state) {
      activeLobbyRoarState = null;
    }
  }, fadeDuration * 1000);
}

// ----------------------------------------------------------------------------
// STAGGERED ERUPTION & MENACING CLAWING ANIMATION (Lobby Only)
// ----------------------------------------------------------------------------

function updateLobbyRisingHands(dt) {
  // Immediately return and hide group if player is outside lobby area
  if (!isPlayerInLobbyArea()) {
    if (lobbyRisingHandsGroup && lobbyRisingHandsGroup.visible) {
      lobbyRisingHandsGroup.visible = false;
    }
    stopLobbyZombieRoar();
    lobbyLastPlayerInRitual = false;
    lobbyLastLocalInRitual = false;
    return;
  }

  if (!lobbyRisingHandsGroup || !lobbyRisingHandsList || lobbyRisingHandsList.length === 0) return;
  lobbyRisingHandsGroup.visible = true;

  // Determine if local player or ANY player is inside ritual circle (radius <= 56)
  const localInRitual = Boolean(hasJoined && Math.hypot(localX - LOBBY_COMPUTER_X, localZ - LOBBY_COMPUTER_Z) <= 56);
  let playerInRitual = localInRitual;
  if (!playerInRitual && players) {
    for (const pid in players) {
      const pl = players[pid];
      if (!pl) continue;
      const pm = playerMeshes[pid];
      const px = pm ? pm.position.x : pl.x;
      const pz = pm ? pm.position.z : pl.z;
      if (px !== undefined && pz !== undefined) {
        if (Math.hypot(px - LOBBY_COMPUTER_X, pz - LOBBY_COMPUTER_Z) <= 56) {
          playerInRitual = true;
          break;
        }
      }
    }
  }

  // Playback behavior while isPlayerInLobbyArea() is true:
  // Whenever any player is inside the 56-unit ritual circle, keep it playing nonstop.
  // When all players step outside, smoothly fade down to 0 (~1.2s) and stop cleanly.
  if (playerInRitual) {
    playLobbyZombieRoar();
  } else {
    stopLobbyZombieRoar();
  }

  lobbyLastLocalInRitual = localInRitual;
  lobbyLastPlayerInRitual = playerInRitual;

  const handTime = performance.now() * 0.0005;
  const safeDt = Math.min(dt || 0.016, 0.1);

  for (let i = 0; i < lobbyRisingHandsList.length; i++) {
    const h = lobbyRisingHandsList[i];
    if (playerInRitual) {
      h.delayTimer = Math.min(1.0, h.delayTimer + safeDt);
      if (h.delayTimer >= h.staggerDelay) {
        // Snap hands upward out of the soil
        h.emergeProgress = Math.min(1.0, h.emergeProgress + safeDt * 4.6);
      }
    } else {
      h.delayTimer = Math.max(0.0, h.delayTimer - safeDt * 2.2);
      // Slowly drag hands back down into the soil until underground
      h.emergeProgress = Math.max(0.0, h.emergeProgress - safeDt * 1.6);
    }

    // While buried (emergeProgress <= 0.01), hide mesh completely so GPU skips drawing
    if (h.emergeProgress <= 0.01) {
      h.root.visible = false;
      h.root.position.y = h.baseY - 4.2;
      continue;
    }

    h.root.visible = true;
    // Smooth cubic ease out for vertical bursting motion
    const easeY = 1.0 - Math.pow(1.0 - h.emergeProgress, 3);
    h.root.position.y = (h.baseY - 4.2) + 4.2 * easeY;

    // Menacing slow clawing animation (frequencies reduced ~50% to prevent jitter)
    const ag = h.emergeProgress;
    const t = handTime * 12.0 + h.phase;

    // Erratic wrist jitter on rotation.x, rotation.z, and rotation.y
    const jitterX = (Math.sin(t * 1.1) * 0.22 + Math.cos(t * 2.3) * 0.13) * ag;
    const jitterZ = (Math.cos(t * 1.3) * 0.22 + Math.sin(t * 2.7) * 0.13) * ag;
    const jitterY = Math.sin(t * 0.95) * 0.15 * ag;

    h.wristGroup.rotation.x = h.baseTiltX + jitterX;
    h.wristGroup.rotation.z = h.baseTiltZ + jitterZ;
    h.wristGroup.rotation.y = jitterY;

    // Creepy clawing finger curls (~50% slower frequencies)
    for (let f = 0; f < h.fingers.length; f++) {
      const finger = h.fingers[f];
      const ft = handTime * 9.5 + h.phase + f * 1.4;
      const curl = Math.sin(ft) * 0.38 + Math.cos(ft * 2.2) * 0.18;
      finger.joint.rotation.x = finger.baseRotX - 0.45 * ag + curl * ag;
      finger.joint.rotation.z = finger.baseRotZ + Math.sin(ft * 1.6) * 0.12 * ag;
      if (finger.subJoint) {
        finger.subJoint.rotation.x = finger.subBaseRotX - 0.52 * ag + Math.sin(ft + 0.9) * 0.42 * ag;
      }
    }
  }
}

function createStagingLobbyVisuals() {
  if (!scene) return;
  const old = scene.getObjectByName('stagingLobbyVisuals'); if (old) scene.remove(old);
  const group = new THREE.Group(); group.name = 'stagingLobbyVisuals';
  const cx = (LOBBY_AREA.minX + LOBBY_AREA.maxX) / 2, cz = (LOBBY_AREA.minZ + LOBBY_AREA.maxZ) / 2;

  lobbyFlamesList.length = 0;
  lobbyRitualLight = null;
  lobbyRitualFlare = 0.0;
  lobbyRisingHandsGroup = null;
  lobbyRisingHandsList = [];
  lobbyLastPlayerInRitual = false;
  lobbyLastLocalInRitual = false;
  loadLobbyZombieRoarBuffer();

  // Single flat, unlit pitch-black ground plane extending well past outer dead trees into FogExp2 mist (zero FPS hit)
  const skirtMat = new THREE.MeshBasicMaterial({
    color: 0x030305,
    fog: true
  });
  const groundSkirt = new THREE.Mesh(new THREE.PlaneGeometry(1600, 1600), skirtMat);
  groundSkirt.rotation.x = -Math.PI / 2;
  groundSkirt.position.set(cx, 0.18, cz);
  groundSkirt.receiveShadow = false;
  group.add(groundSkirt);

  // Dark matte earthy soil floor surface (#1e1814 - #28211b) with painted faint weathered pale-ash ritual circle
  const soilTexture = createLobbyDarkSoilTexture();
  const floorMat = new THREE.MeshStandardMaterial({
    color: 0x241d18,
    map: soilTexture,
    roughness: 0.95,
    metalness: 0.0,
    flatShading: false
  });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(cx, 0.35, cz);
  floor.receiveShadow = true;
  group.add(floor);

  // Weathered dark-gray graveyard stone walls, rusted iron fence spikes, dead forest silhouette & corner torches
  buildLobbyGraveyardWalls(group, cx, cz);

  // 6 small stone fire pits in a circular ritual ring around the stump with wide walkway gap on spawn side
  buildLobbyRitualFirePits(group, cx, cz);

  // 8 low-poly forearms + clawed hands (4 around ritual circle + 4 bursting out of grave mounds)
  buildLobbyRisingHands(group, cx, cz);

  // Blood-Red Moon with subtle crimson halo visible high in the lobby night sky
  const bloodMoon = createLobbyBloodMoon(cx, cz);
  group.add(bloodMoon);
  lobbyBloodMoon = bloodMoon;
  lobbyBloodMoon.visible = isPlayerInLobbyArea();

  // Center Lobby Settings Object: Gnarled Tree Trunk, Roots, Vines, Blood, Hand, and Crawling Worms
  lobbyComputerGroup = new THREE.Group();
  lobbyComputerGroup.name = 'lobbyComputer';

  // 1. Gnarled tree trunk
  const trunkData = buildLobbyTreeTrunk();
  lobbyComputerGroup.add(trunkData.mesh);
  lobbyComputerCubeMat = trunkData.mat;

  // 2. Sprawling twisted roots across the floor
  const rootsMesh = buildLobbyRoots(trunkData.mat);
  lobbyComputerGroup.add(rootsMesh);

  // 3. Wrapped thorny vines
  const vinesData = buildLobbyVines(trunkData.height);
  lobbyComputerGroup.add(vinesData.group);

  // 4. Bloody top pool & dripping streaks
  const bloodData = buildLobbyBloodyTopAndDrips(trunkData.height);
  lobbyComputerGroup.add(bloodData.group);
  lobbyBloodMat = bloodData.mat;

  // 5. Severed creepy hand
  const handData = buildLobbySeveredHand(trunkData.height + 0.08);
  lobbyComputerGroup.add(handData.group);
  lobbyHandState = handData;

  // 6. Realistic crawling worms
  const wormsData = buildLobbyCrawlingWorms(trunkData.height);
  lobbyComputerGroup.add(wormsData.root);
  lobbyWormsList = wormsData.list;

  // 7. Raycast & Interaction Collider (covers trunk, roots base, and hand at chest height)
  const colliderGeo = new THREE.CylinderGeometry(8.5, 11.5, 16, 12);
  const colliderMat = new THREE.MeshBasicMaterial({ visible: false });
  const collider = new THREE.Mesh(colliderGeo, colliderMat);
  collider.position.set(0, 8, 0);
  collider.name = 'lobbyComputerCollider';
  lobbyComputerGroup.add(collider);

  // 8. Eerie deep crimson/amber point light at stump top
  const glow = new THREE.PointLight(0x8a1515, 85, 240, 1.7);
  glow.position.set(0, trunkData.height + 3.5, 0);
  lobbyComputerGroup.add(glow);
  lobbyGlowLight = glow;

  // 9. Subtle dim cool overhead accent light above the stump so dark soil, glossy blood, pale hand, and worms stay crisp and readable
  const stumpAccentLight = new THREE.PointLight(0xdce8ff, 60, 120, 1.6);
  stumpAccentLight.position.set(0, trunkData.height + 15, 0);
  stumpAccentLight.name = 'stumpAccentLight';
  lobbyComputerGroup.add(stumpAccentLight);

  lobbyComputerGroup.position.set(cx, 0, cz);
  group.add(lobbyComputerGroup);
  scene.add(group);
}

function initThree() {
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x87ceeb);
  scene.fog = new THREE.Fog(0xcde6c7, 600, 2200);

  camera = new THREE.PerspectiveCamera(DEFAULT_FOV, window.innerWidth / window.innerHeight, 0.1, 5000);
  camera.position.set(localX || worldWidth / 2, PLAYER_EYE_HEIGHT, localZ || worldHeight / 2);

  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  document.body.appendChild(renderer.domElement);

  ambientLight = new THREE.AmbientLight(0xffffff, 0.75);
  scene.add(ambientLight);

  hemisphereLight = new THREE.HemisphereLight(0xffffff, 0x6b4630, 0.5);
  hemisphereLight.position.set(0, 100, 0);
  scene.add(hemisphereLight);

  directionalLight = new THREE.DirectionalLight(0xffffff, 0.9);
  directionalLight.position.set(120, 200, 80);
  directionalLight.castShadow = true;
  directionalLight.shadow.mapSize.width = 2048;
  directionalLight.shadow.mapSize.height = 2048;
  directionalLight.shadow.camera.near = 1;
  directionalLight.shadow.camera.far = 2000;
  directionalLight.shadow.camera.left = -800;
  directionalLight.shadow.camera.right = 800;
  directionalLight.shadow.camera.top = 800;
  directionalLight.shadow.camera.bottom = -800;
  scene.add(directionalLight);

  sunTarget = new THREE.Object3D();
  sunTarget.position.set(worldWidth / 2, 0, worldHeight / 2);
  scene.add(sunTarget);
  directionalLight.target = sunTarget;

  const floorGeo = new THREE.PlaneGeometry(worldWidth, worldHeight);
  const floorMat = new THREE.MeshStandardMaterial({ color: 0xa36405, side: THREE.DoubleSide });
  floorMesh = new THREE.Mesh(floorGeo, floorMat);
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.position.set(worldWidth / 2, 0, worldHeight / 2);
  floorMesh.receiveShadow = true;
  scene.add(floorMesh);

  gridHelper = new THREE.GridHelper(Math.max(worldWidth, worldHeight), Math.max(worldWidth, worldHeight) / GRID_SIZE, 0x000000, 0x000000);
  gridHelper.material.opacity = 0.08;
  gridHelper.material.transparent = true;
  gridHelper.position.set(worldWidth / 2, 0.2, worldHeight / 2);
  scene.add(gridHelper);

  mapGroup = new THREE.Group();
  propGroup = new THREE.Group();
  playerGroup = new THREE.Group();
  tracerGroup = new THREE.Group();
  scene.add(mapGroup);
  scene.add(propGroup);
  scene.add(playerGroup);
  scene.add(tracerGroup);

  audioListener = new THREE.AudioListener();
  camera.add(audioListener);
  initFirstPersonWeapon();

  // The water loop is loaded ONCE — every auto-discovered fountain shares this buffer.
  const audioLoader = new THREE.AudioLoader();
  audioLoader.load('fountain.mp3', (buffer) => {
      fountainAudioBuffer = buffer;
      fountainAudioReady = true;
      // The map may have finished loading first: attach the buffer to fountains that already exist.
      for (const fountain of fountains) {
        if (fountain.sound && !fountain.sound.buffer) configureFountainSound(fountain.sound, buffer);
      }
      if (controls && controls.isLocked) startFountainAudio();
    }, undefined, (error) => console.error('FAILED to load fountain.mp3:', error));

  // Player footstep SFX — non-positional, attached to the camera's audio listener.
  const footstepAudioLoader = new THREE.AudioLoader();
  footstepSound = new THREE.Audio(audioListener);
  footstepAudioLoader.load('footstep.mp3', (buffer) => {
    footstepSound.setBuffer(buffer);
    footstepSound.setVolume(0.5);
    footstepAudioReady = true;
  }, undefined, (err) => console.error("Failed to load footstep.mp3", err));

  // Concrete-path footstep SFX — played while walking on "Path_Straight" blocks.
  const concreteAudioLoader = new THREE.AudioLoader();
  concreteFootstepSound = new THREE.Audio(audioListener);
  concreteAudioLoader.load('footsteponconcrete.mp3', (buffer) => {
    concreteFootstepSound.setBuffer(buffer);
    concreteFootstepSound.setVolume(0.6);
    concreteAudioReady = true;
  }, undefined, (err) => console.error("Failed to load footsteponconcrete.mp3", err));

  // Player jump-landing SFX — non-positional, attached to the camera's audio listener.
  const landingAudioLoader = new THREE.AudioLoader();
  landingSound = new THREE.Audio(audioListener);
  landingAudioLoader.load('jumplanding.mp3', (buffer) => {
    landingSound.setBuffer(buffer);
    landingSound.setVolume(0.6); // Adjust volume here (0.0 to 1.0)
    landingAudioReady = true;
  }, undefined, (err) => console.error("Failed to load jumplanding.mp3", err));

  const gunshotAudioLoader = new THREE.AudioLoader();
  gunshotSound = new THREE.Audio(audioListener);
  gunshotAudioLoader.load('gunshot.mp3', (buffer) => {
    gunshotSound.setBuffer(buffer);
    gunshotSound.setVolume(0.7); // Adjust volume (0.0 to 1.0)
    gunshotAudioReady = true;
  }, undefined, (err) => console.error("Failed to load gunshot.mp3", err));

  // Skeleton screech SFX — non-positional, attached to the camera's audio listener.
  // (Named screechAudioLoader because 'audioLoader' is already declared above for the fountain.)
  const screechAudioLoader = new THREE.AudioLoader();

  // Run/Aggro sound
  screechRunSound = new THREE.Audio(audioListener);
  screechAudioLoader.load('monsterscreechrun.mp3', (buffer) => {
    screechRunSound.setBuffer(buffer);
    screechRunSound.setVolume(0.8);
    screechRunReady = true;
  }, undefined, (err) => console.error("Failed to load monsterscreechrun.mp3", err));

  // Rest/Return sound
  screechRestSound = new THREE.Audio(audioListener);
  screechAudioLoader.load('monsterscreechrest.mp3', (buffer) => {
    screechRestSound.setBuffer(buffer);
    screechRestSound.setVolume(0.8);
    screechRestReady = true;
  }, undefined, (err) => console.error("Failed to load monsterscreechrest.mp3", err));

  controls = new PointerLockControls(camera, renderer.domElement);

  // Expose to window for index.html settings / fog controls
  window.__gameScene = scene;
  window.__gameCamera = camera;
  window.__gameRenderer = renderer;
  window.__gameControls = controls;
  window.__gameAudioListener = audioListener;
  window.__playerGroup = playerGroup;
  window.__players = players;
  window.__playerMeshes = playerMeshes;
  window.__gameSfxSounds = [footstepSound, concreteFootstepSound, landingSound, gunshotSound, screechRunSound, screechRestSound];
  if (window.__applyGameSettings) {
    try { window.__applyGameSettings(); } catch (e) {}
  }

  controls.addEventListener('lock', () => {
    if (crosshair) crosshair.classList.remove('hidden');
    if (lockHint) lockHint.classList.add('hidden');
    if (audioListener && audioListener.context.state === 'suspended') {
      audioListener.context.resume();
    }
    startFountainAudio();
  });
  controls.addEventListener('unlock', () => {
    resetInputState();
    if (!hasJoined || !amAlive || !mainMenu.classList.contains('hidden') || !deathScreen.classList.contains('hidden')) {
      if (crosshair) crosshair.classList.add('hidden');
      if (lockHint) lockHint.classList.add('hidden');
    } else {
      if (crosshair) crosshair.classList.remove('hidden');
      if (lockHint) lockHint.classList.remove('hidden');
    }
  });

  window.addEventListener('resize', onWindowResize);
  
  
  // --- AUTO-TILING FLOOR (seamless tiles stretched across the full world) ---
  loadMapModel('Wasteland_clear.glb').then(template => {
    const TILE_SIZE = 150; 
    const scaleX = TILE_SIZE / (template.size.x || 100);
    const scaleZ = TILE_SIZE / (template.size.z || 100);
    for (let x = 0; x < 3000; x += TILE_SIZE) {
      for (let z = 0; z < 3000; z += TILE_SIZE) {
        const clone = SkeletonUtils.clone(template.scene);
        clone.scale.set(scaleX, 1, scaleZ);
        clone.position.set(x + (TILE_SIZE / 2), 0, z + (TILE_SIZE / 2));
        mapGroup.add(clone);
      }
    }
  }).catch(err => console.error("Error loading floor:", err));

	const gltfLoader = new GLTFLoader();
  
	// Initialize Draco loader for compressed map files
	const dracoLoader = new DRACOLoader();
	dracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.6/');
	gltfLoader.setDRACOLoader(dracoLoader);

	gltfLoader.load('oldCityCenterMap.glb', function(gltf) {
      const myCustomMap = gltf.scene;
      myCustomMap.position.set(1500, 1, 1500);
      myCustomMap.scale.set(1, 1, 1);
      mapGroup.add(myCustomMap);

      // Refresh world matrices so getWorldPosition() returns final coordinates.
      myCustomMap.updateMatrixWorld(true);
      inspectMapPropSizes(myCustomMap);

      // Hide any baked floating banner/sign mesh if present in oldCityCenterMap.glb
      myCustomMap.traverse((node) => {
        if (node.name && (/banner/i.test(node.name) || (/sign/i.test(node.name) && /city|center|old/i.test(node.name)))) {
          node.visible = false;
        }
      });

      const pos = new THREE.Vector3();
      let discovered = 0;

      // --- AUTO-DISCOVER EVERY FOUNTAIN: no hardcoded coordinates needed ---
      myCustomMap.traverse((node) => {
        if (!node.name || node.name.toLowerCase().indexOf('fountain') === -1) return;

        // If this node sits inside another fountain-named node, skip it so a
        // fountain built from several named submeshes only spawns ONE system.
        let ancestor = node.parent;
        while (ancestor) {
          if (ancestor.name && ancestor.name.toLowerCase().indexOf('fountain') !== -1) return;
          ancestor = ancestor.parent;
        }

        node.getWorldPosition(pos);         // 1) world position of the fountain
        createFountain(pos, node.name);     // 2-4) particles + positional audio + register
        discovered++;
		});

      console.log(`[fountains] Auto-discovered ${discovered} fountain(s) in oldCityCenterMap.glb`);
		}, undefined, function(error) {
		console.error("Error loading objects map:", error);
		});
	}

function startFountainAudio() {
  if (!fountainAudioReady) return;
  for (const fountain of fountains) {
    const sound = fountain.sound;
    if (!sound || !sound.buffer || sound.isPlaying) continue;
    try { sound.play(); } catch (err) {}
  }
}


function onWindowResize() {
  if (!camera || !renderer) return;
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}

function loadCrateModel() {
  return new Promise((resolve, reject) => {
    const loader = new GLTFLoader();
    loader.load(CRATE_MODEL_URL, (gltf) => {
        const modelScene = gltf.scene;
        const box = new THREE.Box3().setFromObject(modelScene);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);
        const offsetX = -center.x;
        const offsetY = -box.min.y;
        const offsetZ = -center.z;
        modelScene.position.set(offsetX, offsetY, offsetZ);
        modelScene.updateMatrixWorld(true);

        const normalizedBox = new THREE.Box3().setFromObject(modelScene);
        const normalizedSize = new THREE.Vector3();
        const normalizedCenter = new THREE.Vector3();
        normalizedBox.getSize(normalizedSize);
        normalizedBox.getCenter(normalizedCenter);

        modelScene.traverse((node) => {
          if (node.isMesh) {
            node.castShadow = true;
            node.receiveShadow = true;
          }
        });

        resolve({ scene: modelScene, size: normalizedSize, center: normalizedCenter });
      }, undefined, (error) => reject(error));
  });
}

function loadGhoulModel() {
  return new Promise((resolve, reject) => {
    const loader = new GLTFLoader();
    loader.load('ghoul.glb', (gltf) => {
        const modelScene = gltf.scene;
        modelScene.traverse((node) => {
          if (node.isMesh) {
            node.castShadow = true;
            node.receiveShadow = true;
          }
        });
        resolve({ scene: gltf.scene, animations: gltf.animations });
      }, undefined, (error) => reject(error));
  });
}

// ==========================================
// In-Game 3D Weapon Sync & Viewmodel System
// ==========================================
const weaponModelCache = new Map();
const weaponModelPromises = new Map();
const weaponGLTFLoader = new GLTFLoader();

function getWeaponModelUrl(weaponId) {
  const clean = cleanItemId(weaponId) || weaponId;
  const item = STORE_CATALOG[clean] || STORE_CATALOG[weaponId] || WEAPON_REGISTRY.find(w => w.id === weaponId || w.id === clean);
  let file = (item && item.file) || (clean + '.glb');
  if (!file.toLowerCase().endsWith('.glb')) file += '.glb';
  return `/Skins/Weapons/${file}`;
}

function loadWeaponModel(weaponId) {
  const url = getWeaponModelUrl(weaponId);
  if (weaponModelCache.has(url)) {
    return Promise.resolve(weaponModelCache.get(url));
  }
  if (weaponModelPromises.has(url)) {
    return weaponModelPromises.get(url);
  }

  const promise = new Promise((resolve, reject) => {
    weaponGLTFLoader.load(
      url,
      (gltf) => {
        const scene = gltf.scene;
        const badNodes = [];
        scene.traverse((node) => {
          if (node.isLight || node.isCamera) badNodes.push(node);
        });
        badNodes.forEach((node) => {
          if (node.parent) node.parent.remove(node);
        });
        weaponModelCache.set(url, gltf);
        resolve(gltf);
      },
      undefined,
      (err) => {
        console.warn('[weapon-model] Failed to load weapon model from:', url, err);
        if (!url.includes('militiaCarbine.glb')) {
          loadWeaponModel('standardRifle').then(resolve).catch(reject);
        } else {
          reject(err);
        }
      }
    );
  });
  weaponModelPromises.set(url, promise);
  return promise;
}

function createWeaponMeshInstance(gltf, isFirstPerson = false) {
  let weaponRoot = null;
  if (SkeletonUtils && typeof SkeletonUtils.clone === 'function' && gltf && gltf.scene) {
    weaponRoot = SkeletonUtils.clone(gltf.scene);
  } else if (gltf && gltf.scene) {
    weaponRoot = gltf.scene.clone(true);
  }
  if (!weaponRoot) return null;

  weaponRoot.traverse((child) => {
    child.visible = true;
    child.frustumCulled = false;
    if (child.isMesh || child.isSkinnedMesh) {
      if (!isFirstPerson) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
      if (child.material) {
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        mats.forEach((mat) => {
          mat.depthWrite = true;
          mat.depthTest = true;
          mat.needsUpdate = true;
        });
      }
    }
  });

  weaponRoot.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(weaponRoot);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const maxDim = Math.max(size.x, size.y, size.z) || 1;
  const targetDim = isFirstPerson ? 0.38 : 0.52;
  const scale = maxDim > 0.0001 ? targetDim / maxDim : 1;
  weaponRoot.scale.setScalar(scale);

  weaponRoot.position.set(-center.x * scale, -center.y * scale, -center.z * scale);
  weaponRoot.updateMatrixWorld(true);

  const wrapper = new THREE.Group();
  wrapper.name = 'weaponMeshInstance';
  wrapper.add(weaponRoot);
  return wrapper;
}

// First-Person Viewmodel
let fpsWeaponGroup = null;
let currentFpsWeaponId = null;
let fpsWeaponLoadToken = 0;
let fpsRecoilPos = 0;
let fpsRecoilRot = 0;

function initFirstPersonWeapon() {
  if (fpsWeaponGroup || !camera) return;
  fpsWeaponGroup = new THREE.Group();
  fpsWeaponGroup.name = 'fpsWeaponGroup';
  fpsWeaponGroup.position.set(0.24, -0.22, -0.38);
  fpsWeaponGroup.rotation.set(0.04, -0.06, 0.02);
  fpsWeaponGroup.visible = false;
  camera.add(fpsWeaponGroup);
}

function triggerWeaponFireFx() {
  fpsRecoilPos = 0.045;
  fpsRecoilRot = -0.065;
}

function updateLocalFirstPersonWeaponModel() {
  if (!fpsWeaponGroup) {
    initFirstPersonWeapon();
    if (!fpsWeaponGroup) return;
  }

  const isAlive = Boolean(hasJoined && amAlive);
  const isPlaying = matchState === 'playing';
  const me = (players && myId && players[myId]) || null;
  const isDisg = myRole === 'prop' && (isDisguised || Boolean(me && (me.currentDisguiseName || me.disguise || me.propId)));

  if (!isAlive || !isPlaying || isDisg) {
    fpsWeaponGroup.visible = false;
    return;
  }

  const role = myRole === 'prop' ? 'prop' : 'hunter';
  const roleLoadout = (myEquippedLoadout && myEquippedLoadout[role]) || DEFAULT_EQUIPPED_LOADOUT[role];
  const activeSlot = (equippedWeapon === 'secondary') ? 'secondary' : 'primary';
  const weaponId = roleLoadout[activeSlot] || DEFAULT_EQUIPPED_LOADOUT[role][activeSlot];

  if (currentFpsWeaponId === weaponId && fpsWeaponGroup.children.length > 0) {
    fpsWeaponGroup.visible = true;
    return;
  }

  currentFpsWeaponId = weaponId;
  const token = ++fpsWeaponLoadToken;

  loadWeaponModel(weaponId).then((gltf) => {
    if (fpsWeaponLoadToken !== token) return;
    while (fpsWeaponGroup.children.length > 0) {
      const child = fpsWeaponGroup.children[0];
      fpsWeaponGroup.remove(child);
      disposeMeshHierarchy(child);
    }
    const instance = createWeaponMeshInstance(gltf, true);
    if (instance) {
      fpsWeaponGroup.add(instance);
    }
    const stillDisg = myRole === 'prop' && (isDisguised || Boolean(players[myId]?.currentDisguiseName) || Boolean(players[myId]?.disguise));
    fpsWeaponGroup.visible = Boolean(hasJoined && amAlive && matchState === 'playing' && !stillDisg);
  }).catch((err) => {
    console.warn('[fps-weapon] Failed to load model for:', weaponId, err);
  });
}

function updateFirstPersonWeapon(dt) {
  if (!fpsWeaponGroup || !fpsWeaponGroup.visible) return;
  if (fpsRecoilPos > 0.0005) {
    fpsRecoilPos = THREE.MathUtils.lerp(fpsRecoilPos, 0, 1 - Math.exp(-15 * dt));
  } else {
    fpsRecoilPos = 0;
  }
  if (Math.abs(fpsRecoilRot) > 0.0005) {
    fpsRecoilRot = THREE.MathUtils.lerp(fpsRecoilRot, 0, 1 - Math.exp(-15 * dt));
  } else {
    fpsRecoilRot = 0;
  }

  const isMoving = hasJoined && amAlive && (keys.w || keys.a || keys.s || keys.d);
  const time = performance.now() * 0.006;
  const bobX = isMoving ? Math.sin(time) * 0.006 : Math.sin(time * 0.3) * 0.0015;
  const bobY = isMoving ? Math.cos(time * 2) * 0.005 : Math.cos(time * 0.6) * 0.001;

  const targetX = (isAiming && myRole === 'hunter') ? 0 : (0.24 + bobX);
  const targetY = (isAiming && myRole === 'hunter') ? -0.16 : (-0.22 + bobY);
  const targetZ = (isAiming && myRole === 'hunter') ? (-0.32 + fpsRecoilPos) : (-0.38 + fpsRecoilPos);

  fpsWeaponGroup.position.x = THREE.MathUtils.lerp(fpsWeaponGroup.position.x, targetX, 1 - Math.exp(-12 * dt));
  fpsWeaponGroup.position.y = THREE.MathUtils.lerp(fpsWeaponGroup.position.y, targetY, 1 - Math.exp(-12 * dt));
  fpsWeaponGroup.position.z = THREE.MathUtils.lerp(fpsWeaponGroup.position.z, targetZ, 1 - Math.exp(-12 * dt));

  fpsWeaponGroup.rotation.x = THREE.MathUtils.lerp(fpsWeaponGroup.rotation.x, 0.04 + fpsRecoilRot, 1 - Math.exp(-12 * dt));
}

// Remote Third-Person Weapon Model
function findRightHandBone(model) {
  if (!model) return null;
  let handBone = null;
  model.traverse((node) => {
    if (handBone) return;
    if (node.isBone) {
      const name = (node.name || '').toLowerCase().replace(/[\s\-_:]/g, '');
      if (name.includes('righthand') || name.includes('handr') || name.includes('rhand') || (name.includes('hand') && name.endsWith('r'))) {
        handBone = node;
      }
    }
  });
  return handBone;
}

function updateRemotePlayerWeaponModel(id) {
  const player = players[id];
  const playerRoot = playerMeshes[id];
  if (!playerRoot || !playerRoot.userData) return;
  const ud = playerRoot.userData;
  const weaponHolder = ud.weaponHolder;
  if (!weaponHolder) return;

  const isMe = id === myId;
  if (isMe) {
    weaponHolder.visible = false;
    return;
  }

  const isAlive = Boolean(player && player.alive);
  const isDisg = Boolean(player && (player.disguise || (player.isProp && player.propId) || ud.isDisguised));

  if (!isAlive || isDisg || matchState !== 'playing') {
    weaponHolder.visible = false;
    return;
  }

  weaponHolder.visible = true;

  const role = player.role === 'prop' ? 'prop' : 'hunter';
  const roleLoadout = (player.equippedLoadout && player.equippedLoadout[role]) || DEFAULT_EQUIPPED_LOADOUT[role];
  const activeSlot = (player.activeWeaponSlot === 'secondary') ? 'secondary' : 'primary';
  const weaponId = player.activeWeaponId || roleLoadout[activeSlot] || DEFAULT_EQUIPPED_LOADOUT[role][activeSlot];

  if (ud.currentHeldWeaponId === weaponId && weaponHolder.children.length > 0) {
    return;
  }

  ud.currentHeldWeaponId = weaponId;
  ud.weaponLoadToken = (ud.weaponLoadToken || 0) + 1;
  const token = ud.weaponLoadToken;

  loadWeaponModel(weaponId).then((gltf) => {
    if (ud.weaponLoadToken !== token) return;
    while (weaponHolder.children.length > 0) {
      const child = weaponHolder.children[0];
      weaponHolder.remove(child);
      disposeMeshHierarchy(child);
    }
    const instance = createWeaponMeshInstance(gltf, false);
    if (instance) {
      weaponHolder.add(instance);
    }
    const stillDisg = Boolean(player && (player.disguise || (player.isProp && player.propId) || ud.isDisguised));
    weaponHolder.visible = Boolean(player && player.alive && !stillDisg && matchState === 'playing');
  }).catch((err) => {
    console.warn('[remote-weapon] Failed to load model for:', weaponId, err);
  });
}

// ===========================
// Character Skin System
// ===========================
// CHARACTER SKINS & 3D MODELS
// ===========================
const skinGLTFLoader = new GLTFLoader();
const skinModelCache = {};
const skinModelPromises = {};

const CHARACTER_RUN_SPEED = 55;
const CHARACTER_WALK_SPEED = 3;
const CHARACTER_ANIM_FADE = 0.2;

const playerMixers = {};

// Procedural 3D Visual Themes (All 23 Skins)
const STORE_SKIN_STYLES = {
  Casual_Character: {
    name: 'Casual Character',
    torsoColor: 0x2b3e50,
    torsoRoughness: 0.75,
    torsoMetalness: 0.1,
    vestColor: 0x3d566e,
    vestRoughness: 0.65,
    vestMetalness: 0.15,
    pantsColor: 0x1f2937,
    armColor: 0x2b3e50,
    headColor: 0x4a3b32,
    visorColor: 0x00d4ff
  },
  Casual_w: {
    name: 'Casual Female',
    torsoColor: 0x2e4a3d,
    torsoRoughness: 0.7,
    torsoMetalness: 0.1,
    vestColor: 0x233a30,
    vestRoughness: 0.65,
    vestMetalness: 0.15,
    pantsColor: 0x1f2421,
    armColor: 0x2e4a3d,
    headColor: 0x3d2b1f,
    visorColor: 0x2ecc71
  },
  Beach_Character: {
    name: 'Beach Character',
    torsoColor: 0x00a896,
    torsoRoughness: 0.8,
    torsoMetalness: 0.05,
    vestColor: 0xf4a261,
    vestRoughness: 0.75,
    vestMetalness: 0.05,
    pantsColor: 0xe9c46a,
    armColor: 0x00a896,
    headColor: 0xe76f51,
    visorColor: 0xffd166,
    accent: 'beach'
  },
  Casual_w2: {
    name: 'Casual Female 2',
    torsoColor: 0x800e34,
    torsoRoughness: 0.6,
    torsoMetalness: 0.15,
    vestColor: 0x4a091d,
    vestRoughness: 0.7,
    vestMetalness: 0.1,
    pantsColor: 0x2b2d42,
    armColor: 0x800e34,
    headColor: 0x1f1a24,
    visorColor: 0xe056fd
  },
  Farmer: {
    name: 'Farmer',
    torsoColor: 0xb03a2e,
    torsoRoughness: 0.85,
    torsoMetalness: 0.05,
    vestColor: 0x78281f,
    vestRoughness: 0.8,
    vestMetalness: 0.1,
    pantsColor: 0x1b4f72,
    armColor: 0xb03a2e,
    headColor: 0x6e2c00,
    visorColor: 0xf39c12,
    accent: 'farmer'
  },
  Hoodie_Character: {
    name: 'Hoodie Character',
    torsoColor: 0x1c2833,
    torsoRoughness: 0.8,
    torsoMetalness: 0.1,
    vestColor: 0x273746,
    vestRoughness: 0.7,
    vestMetalness: 0.15,
    pantsColor: 0x17202a,
    armColor: 0x1c2833,
    headColor: 0x212f3d,
    visorColor: 0x58d68d,
    accent: 'hoodie'
  },
  Worker: {
    name: 'Worker',
    torsoColor: 0xd35400,
    torsoRoughness: 0.65,
    torsoMetalness: 0.2,
    vestColor: 0xe67e22,
    vestRoughness: 0.6,
    vestMetalness: 0.25,
    pantsColor: 0x2c3e50,
    armColor: 0xd35400,
    headColor: 0xf1c40f,
    visorColor: 0xf39c12,
    accent: 'worker'
  },
  Worker_w: {
    name: 'Worker Female',
    torsoColor: 0xe67e22,
    torsoRoughness: 0.65,
    torsoMetalness: 0.2,
    vestColor: 0xd35400,
    vestRoughness: 0.6,
    vestMetalness: 0.25,
    pantsColor: 0x34495e,
    armColor: 0xe67e22,
    headColor: 0xf39c12,
    visorColor: 0xf1c40f,
    accent: 'worker'
  },
  Adventurer: {
    name: 'Adventurer',
    torsoColor: 0x5d6d7e,
    torsoRoughness: 0.7,
    torsoMetalness: 0.2,
    vestColor: 0x34495e,
    vestRoughness: 0.65,
    vestMetalness: 0.2,
    pantsColor: 0x212f3d,
    armColor: 0x5d6d7e,
    headColor: 0x6e2c00,
    visorColor: 0x5dade2,
    accent: 'adventurer'
  },
  Business_Man: {
    name: 'Business Man',
    torsoColor: 0x1b2631,
    torsoRoughness: 0.5,
    torsoMetalness: 0.3,
    vestColor: 0x212f3d,
    vestRoughness: 0.45,
    vestMetalness: 0.25,
    pantsColor: 0x17202a,
    armColor: 0x1b2631,
    headColor: 0x2c3e50,
    visorColor: 0xe74c3c,
    accent: 'businessman'
  },
  Adventurer_w: {
    name: 'Adventurer Female',
    torsoColor: 0x6c7a89,
    torsoRoughness: 0.7,
    torsoMetalness: 0.2,
    vestColor: 0x4b5320,
    vestRoughness: 0.65,
    vestMetalness: 0.2,
    pantsColor: 0x283020,
    armColor: 0x6c7a89,
    headColor: 0x5c3a21,
    visorColor: 0xa2d240,
    accent: 'adventurer'
  },
  Punk: {
    name: 'Punk',
    torsoColor: 0x18181b,
    torsoRoughness: 0.5,
    torsoMetalness: 0.6,
    vestColor: 0x27272a,
    vestRoughness: 0.6,
    vestMetalness: 0.55,
    pantsColor: 0x3f3f46,
    armColor: 0x18181b,
    headColor: 0xd946ef,
    visorColor: 0xec4899,
    accent: 'punk'
  },
  Suit_w: {
    name: 'Suit Female',
    torsoColor: 0x0f172a,
    torsoRoughness: 0.4,
    torsoMetalness: 0.25,
    vestColor: 0x1e293b,
    vestRoughness: 0.45,
    vestMetalness: 0.15,
    pantsColor: 0x0b0f19,
    armColor: 0x0f172a,
    headColor: 0x1e1e24,
    visorColor: 0xf43f5e,
    accent: 'suit_w'
  },
  Medieval_w: {
    name: 'Medieval Female',
    torsoColor: 0x475569,
    torsoRoughness: 0.3,
    torsoMetalness: 0.85,
    vestColor: 0x991b1b,
    vestRoughness: 0.5,
    vestMetalness: 0.4,
    pantsColor: 0x334155,
    armColor: 0x475569,
    headColor: 0x64748b,
    visorColor: 0xfbbf24,
    accent: 'medieval'
  },
  Soldier_w: {
    name: 'Soldier Female',
    torsoColor: 0x334d3a,
    torsoRoughness: 0.7,
    torsoMetalness: 0.15,
    vestColor: 0x1f2e23,
    vestRoughness: 0.6,
    vestMetalness: 0.3,
    pantsColor: 0x2b3e31,
    armColor: 0x334d3a,
    headColor: 0x1a261c,
    visorColor: 0x22c55e,
    accent: 'soldier'
  },
  Punk_w: {
    name: 'Punk Female',
    torsoColor: 0x4c1d95,
    torsoRoughness: 0.55,
    torsoMetalness: 0.45,
    vestColor: 0x2e1065,
    vestRoughness: 0.6,
    vestMetalness: 0.5,
    pantsColor: 0x1e1b4b,
    armColor: 0x4c1d95,
    headColor: 0x06b6d4,
    visorColor: 0x06b6d4,
    accent: 'punk_w'
  },
  Swat: {
    name: 'SWAT',
    torsoColor: 0x09090b,
    torsoRoughness: 0.4,
    torsoMetalness: 0.4,
    vestColor: 0x18181b,
    vestRoughness: 0.35,
    vestMetalness: 0.5,
    pantsColor: 0x0c0c0e,
    armColor: 0x09090b,
    headColor: 0x18181b,
    visorColor: 0x38bdf8,
    accent: 'swat'
  },
  King: {
    name: 'King',
    torsoColor: 0x581c87,
    torsoRoughness: 0.4,
    torsoMetalness: 0.3,
    vestColor: 0x7e22ce,
    vestRoughness: 0.4,
    vestMetalness: 0.6,
    pantsColor: 0x3b0764,
    armColor: 0x581c87,
    headColor: 0xfbbf24,
    visorColor: 0xf59e0b,
    accent: 'king'
  },
  Witch_w: {
    name: 'Witch Female',
    torsoColor: 0x1e1b4b,
    torsoRoughness: 0.8,
    torsoMetalness: 0.15,
    vestColor: 0x311042,
    vestRoughness: 0.7,
    vestMetalness: 0.2,
    pantsColor: 0x0f0d23,
    armColor: 0x1e1b4b,
    headColor: 0x181028,
    visorColor: 0x10b981,
    accent: 'witch'
  },
  Sci_Fi_Character_w: {
    name: 'Sci-Fi Character Female',
    torsoColor: 0xe2e8f0,
    torsoRoughness: 0.25,
    torsoMetalness: 0.85,
    vestColor: 0x0f172a,
    vestRoughness: 0.3,
    vestMetalness: 0.75,
    pantsColor: 0xcbd5e1,
    armColor: 0xe2e8f0,
    headColor: 0xf8fafc,
    visorColor: 0x00f0ff,
    accent: 'scifi'
  },
  Astronaut: {
    name: 'Astronaut',
    torsoColor: 0xf1f5f9,
    torsoRoughness: 0.5,
    torsoMetalness: 0.2,
    vestColor: 0xe2e8f0,
    vestRoughness: 0.4,
    vestMetalness: 0.35,
    pantsColor: 0xf1f5f9,
    armColor: 0xf1f5f9,
    headColor: 0xffffff,
    visorColor: 0xf59e0b,
    accent: 'astronaut'
  },
  shadowHunter: {
    name: 'Shadow Hunter',
    torsoColor: 0x070709,
    torsoRoughness: 0.9,
    torsoMetalness: 0.15,
    vestColor: 0x12080a,
    vestRoughness: 0.8,
    vestMetalness: 0.3,
    pantsColor: 0x040405,
    armColor: 0x070709,
    headColor: 0x0a0a0d,
    visorColor: 0xff1744,
    accent: 'shadow'
  },
  steelProp: {
    name: 'Steel Prop',
    torsoColor: 0x334155,
    torsoRoughness: 0.3,
    torsoMetalness: 0.85,
    vestColor: 0x475569,
    vestRoughness: 0.35,
    vestMetalness: 0.8,
    pantsColor: 0x1e293b,
    armColor: 0x334155,
    headColor: 0x334155,
    visorColor: 0xf97316,
    accent: 'steel'
  }
};
STORE_SKIN_STYLES.default = STORE_SKIN_STYLES.Casual_Character;

function disposeMeshHierarchy(obj) {
  if (!obj) return;
  obj.traverse((node) => {
    if (node.isMesh || node.isSkinnedMesh) {
      if (node.geometry) node.geometry.dispose();
      if (node.material) {
        if (Array.isArray(node.material)) node.material.forEach((m) => m.dispose());
        else node.material.dispose();
      }
    }
  });
}

function createPlayerBadge(username, role) {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');

    const texture = new THREE.CanvasTexture(canvas);
    texture.minFilter = THREE.LinearFilter;
    const spriteMat = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(spriteMat);
    sprite.scale.set(4.5, 1.125, 1);
    sprite.position.set(0, BADGE_HEIGHT, 0); // Positioned cleanly above character head at targetHeight * 1.12
    sprite.renderOrder = 999;
    sprite.frustumCulled = false;
    sprite.userData.isBadge = true;

    const badgeObj = { canvas, ctx, texture, sprite, lastName: null, lastRole: null };
    updatePlayerBadge(badgeObj, username, role);
    return badgeObj;
  } catch (e) {
    return null;
  }
}

function updatePlayerBadge(badgeObj, username, role) {
  if (!badgeObj || !badgeObj.ctx) return;
  if (badgeObj.sprite) {
    badgeObj.sprite.position.set(0, BADGE_HEIGHT, 0);
  }
  const cleanName = (username || 'Player').substring(0, 15);
  const cleanRole = (role || 'survivor').toLowerCase();
  if (badgeObj.lastName === cleanName && badgeObj.lastRole === cleanRole) return;
  badgeObj.lastName = cleanName;
  badgeObj.lastRole = cleanRole;

  const ctx = badgeObj.ctx;
  ctx.clearRect(0, 0, 256, 64);

  // Background pill
  ctx.fillStyle = 'rgba(10, 15, 24, 0.78)';
  ctx.beginPath();
  if (ctx.roundRect) {
    ctx.roundRect(8, 6, 240, 52, 10);
  } else {
    ctx.rect(8, 6, 240, 52);
  }
  ctx.fill();

  const isHunter = cleanRole === 'hunter';
  const isProp = cleanRole === 'prop';
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = isHunter ? '#ff4d4d' : (isProp ? '#ffa64d' : '#4de2ff');
  ctx.stroke();

  // Username
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 20px monospace, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(cleanName, 128, 23);

  // Role tag
  ctx.fillStyle = isHunter ? '#ff4d4d' : (isProp ? '#ffa64d' : '#4de2ff');
  ctx.font = 'bold 13px monospace, sans-serif';
  const roleText = (cleanRole || 'SURVIVOR').toUpperCase();
  ctx.fillText(`[${roleText}]`, 128, 43);

  badgeObj.texture.needsUpdate = true;
}

function buildProceduralCharacter(player, skinId, isHunter) {
  const cleanId = (typeof skinId === 'string' ? skinId.replace(/\.glb$/i, '').trim() : skinId) || MALE_STARTER_ID;
  const skinStyle = STORE_SKIN_STYLES[cleanId] || STORE_SKIN_STYLES.Casual_Character;

  const characterGroup = new THREE.Group();
  characterGroup.name = 'proceduralCharacterGroup';
  characterGroup.frustumCulled = false;

  const baseHeight = 14.1;
  const scaleFactor = PLAYER_HEIGHT_3D / baseHeight;
  characterGroup.scale.setScalar(scaleFactor);

  const bodyBobGroup = new THREE.Group();
  bodyBobGroup.frustumCulled = false;

  const torsoGeo = new THREE.BoxGeometry(3.6, 5.2, 2.2);
  const torsoMat = new THREE.MeshStandardMaterial({
    color: skinStyle.torsoColor,
    roughness: skinStyle.torsoRoughness,
    metalness: skinStyle.torsoMetalness
  });
  const torso = new THREE.Mesh(torsoGeo, torsoMat);
  torso.position.y = 8.5;
  torso.castShadow = true;
  torso.receiveShadow = true;
  torso.frustumCulled = false;
  bodyBobGroup.add(torso);

  const vestGeo = new THREE.BoxGeometry(3.9, 4.4, 2.5);
  const vestMat = new THREE.MeshStandardMaterial({
    color: skinStyle.vestColor,
    roughness: skinStyle.vestRoughness,
    metalness: skinStyle.vestMetalness
  });
  const vest = new THREE.Mesh(vestGeo, vestMat);
  vest.position.y = 8.7;
  vest.castShadow = true;
  vest.receiveShadow = true;
  vest.frustumCulled = false;
  bodyBobGroup.add(vest);

  const beltGeo = new THREE.BoxGeometry(3.8, 0.7, 2.4);
  const beltMat = new THREE.MeshStandardMaterial({ color: 0x111113, roughness: 0.9 });
  const belt = new THREE.Mesh(beltGeo, beltMat);
  belt.position.y = 6.2;
  belt.castShadow = true;
  belt.receiveShadow = true;
  belt.frustumCulled = false;
  bodyBobGroup.add(belt);

  const headGeo = new THREE.BoxGeometry(2.4, 2.6, 2.4);
  const headMat = new THREE.MeshStandardMaterial({
    color: skinStyle.headColor,
    roughness: 0.65
  });
  const headMesh = new THREE.Mesh(headGeo, headMat);
  headMesh.position.y = 12.8;
  headMesh.castShadow = true;
  headMesh.receiveShadow = true;
  headMesh.frustumCulled = false;
  bodyBobGroup.add(headMesh);

  const visorGeo = new THREE.BoxGeometry(2.1, 0.85, 0.5);
  const visorMat = new THREE.MeshBasicMaterial({
    color: isHunter ? 0xff2222 : skinStyle.visorColor
  });
  const visor = new THREE.Mesh(visorGeo, visorMat);
  visor.position.set(0, 12.8, 1.25);
  visor.frustumCulled = false;
  bodyBobGroup.add(visor);

  // Accent props
  const accent = skinStyle.accent;
  if (accent === 'astronaut') {
    const domeGeo = new THREE.SphereGeometry(1.4, 16, 12);
    const domeMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.05, metalness: 0.95 });
    const dome = new THREE.Mesh(domeGeo, domeMat);
    dome.position.set(0, 12.6, 0.4);
    dome.scale.set(1, 1, 0.9);
    dome.frustumCulled = false;
    bodyBobGroup.add(dome);
  } else if (accent === 'king') {
    const crownGeo = new THREE.CylinderGeometry(1.5, 1.3, 1.0, 8);
    const crownMat = new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.15, metalness: 0.95 });
    const crown = new THREE.Mesh(crownGeo, crownMat);
    crown.position.set(0, 14.2, 0);
    crown.frustumCulled = false;
    bodyBobGroup.add(crown);
  } else if (accent === 'swat') {
    const padGeo = new THREE.BoxGeometry(1.6, 0.9, 1.8);
    const padMat = new THREE.MeshStandardMaterial({ color: 0x18181b, roughness: 0.4, metalness: 0.6 });
    const p1 = new THREE.Mesh(padGeo, padMat); p1.position.set(-2.2, 10.8, 0); p1.frustumCulled = false; bodyBobGroup.add(p1);
    const p2 = new THREE.Mesh(padGeo, padMat); p2.position.set(2.2, 10.8, 0); p2.frustumCulled = false; bodyBobGroup.add(p2);
  } else if (accent === 'worker') {
    const brimGeo = new THREE.CylinderGeometry(1.6, 1.7, 0.3, 12);
    const brimMat = new THREE.MeshStandardMaterial({ color: skinStyle.headColor, roughness: 0.4 });
    const brim = new THREE.Mesh(brimGeo, brimMat);
    brim.position.set(0, 13.7, 0);
    brim.frustumCulled = false;
    bodyBobGroup.add(brim);
  } else if (accent === 'punk' || accent === 'punk_w') {
    const hawkGeo = new THREE.BoxGeometry(0.5, 1.8, 2.6);
    const hawkMat = new THREE.MeshStandardMaterial({ color: skinStyle.headColor, roughness: 0.5 });
    const hawk = new THREE.Mesh(hawkGeo, hawkMat);
    hawk.position.set(0, 14.5, 0);
    hawk.frustumCulled = false;
    bodyBobGroup.add(hawk);
  } else if (accent === 'witch') {
    const brimGeo = new THREE.CylinderGeometry(2.6, 2.6, 0.15, 16);
    const hatMat = new THREE.MeshStandardMaterial({ color: 0x140c20, roughness: 0.85 });
    const brim = new THREE.Mesh(brimGeo, hatMat);
    brim.position.set(0, 13.9, 0);
    brim.frustumCulled = false;
    bodyBobGroup.add(brim);

    const coneGeo = new THREE.ConeGeometry(1.6, 3.2, 10);
    const cone = new THREE.Mesh(coneGeo, hatMat);
    cone.position.set(0, 15.5, -0.2);
    cone.rotation.x = -0.15;
    cone.frustumCulled = false;
    bodyBobGroup.add(cone);
  } else if (accent === 'businessman') {
    const tieGeo = new THREE.BoxGeometry(0.65, 3.2, 0.15);
    const tieMat = new THREE.MeshStandardMaterial({ color: 0x991b1b, roughness: 0.5 });
    const tie = new THREE.Mesh(tieGeo, tieMat);
    tie.position.set(0, 8.6, 1.3);
    tie.frustumCulled = false;
    bodyBobGroup.add(tie);
  } else if (accent === 'farmer' || accent === 'adventurer') {
    const brimGeo = new THREE.CylinderGeometry(2.4, 2.4, 0.2, 16);
    const brimMat = new THREE.MeshStandardMaterial({ color: skinStyle.headColor, roughness: 0.85 });
    const brim = new THREE.Mesh(brimGeo, brimMat);
    brim.position.set(0, 13.9, 0);
    brim.frustumCulled = false;
    bodyBobGroup.add(brim);
  }

  // Arms and Legs
  const armGeo = new THREE.BoxGeometry(1.1, 4.4, 1.2);
  const armMat = new THREE.MeshStandardMaterial({
    color: skinStyle.armColor,
    roughness: 0.7
  });

  const leftArmPivot = new THREE.Group();
  leftArmPivot.position.set(-2.4, 10.6, 0);
  const leftArm = new THREE.Mesh(armGeo, armMat);
  leftArm.position.y = -2.0;
  leftArm.castShadow = true;
  leftArm.receiveShadow = true;
  leftArm.frustumCulled = false;
  leftArmPivot.add(leftArm);
  bodyBobGroup.add(leftArmPivot);

  const rightArmPivot = new THREE.Group();
  rightArmPivot.position.set(2.4, 10.6, 0);
  const rightArm = new THREE.Mesh(armGeo, armMat);
  rightArm.position.y = -2.0;
  rightArm.castShadow = true;
  rightArm.receiveShadow = true;
  rightArm.frustumCulled = false;
  rightArmPivot.add(rightArm);
  bodyBobGroup.add(rightArmPivot);

  characterGroup.add(bodyBobGroup);

  const legGeo = new THREE.BoxGeometry(1.35, 5.8, 1.4);
  const legMat = new THREE.MeshStandardMaterial({
    color: skinStyle.pantsColor,
    roughness: 0.8
  });

  const leftLegPivot = new THREE.Group();
  leftLegPivot.position.set(-1.0, 5.8, 0);
  const leftLeg = new THREE.Mesh(legGeo, legMat);
  leftLeg.position.y = -2.9;
  leftLeg.castShadow = true;
  leftLeg.receiveShadow = true;
  leftLeg.frustumCulled = false;
  leftLegPivot.add(leftLeg);
  characterGroup.add(leftLegPivot);

  const rightLegPivot = new THREE.Group();
  rightLegPivot.position.set(1.0, 5.8, 0);
  const rightLeg = new THREE.Mesh(legGeo, legMat);
  rightLeg.position.y = -2.9;
  rightLeg.castShadow = true;
  rightLeg.receiveShadow = true;
  rightLeg.frustumCulled = false;
  rightLegPivot.add(rightLeg);
  characterGroup.add(rightLegPivot);

  characterGroup.traverse((child) => {
    if (child.isMesh) {
      child.castShadow = true;
      child.receiveShadow = true;
      child.frustumCulled = false;
      if (child.material) {
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => { m.fog = true; });
        } else {
          child.material.fog = true;
        }
      }
    }
  });

  characterGroup.userData.animateWalk = (time, isWalking) => {
    if (isWalking) {
      const armSwing = Math.sin(time * 6) * 0.45;
      const legSwing = Math.sin(time * 6) * 0.55;
      leftArmPivot.rotation.x = armSwing;
      rightArmPivot.rotation.x = -armSwing;
      leftLegPivot.rotation.x = -legSwing;
      rightLegPivot.rotation.x = legSwing;
      bodyBobGroup.position.y = Math.abs(Math.sin(time * 6)) * 0.2;
    } else {
      leftArmPivot.rotation.x = THREE.MathUtils.lerp(leftArmPivot.rotation.x, 0, 0.2);
      rightArmPivot.rotation.x = THREE.MathUtils.lerp(rightArmPivot.rotation.x, 0, 0.2);
      leftLegPivot.rotation.x = THREE.MathUtils.lerp(leftLegPivot.rotation.x, 0, 0.2);
      rightLegPivot.rotation.x = THREE.MathUtils.lerp(rightLegPivot.rotation.x, 0, 0.2);
      bodyBobGroup.position.y = THREE.MathUtils.lerp(bodyBobGroup.position.y, 0, 0.2);
    }
  };

  return characterGroup;
}

function skinFileForId(skinId) {
  const clean = cleanSkinId(skinId) || MALE_STARTER_ID;
  if (STORE_CATALOG[clean] && STORE_CATALOG[clean].file) {
    return STORE_CATALOG[clean].file;
  }
  const simplified = clean.toLowerCase().replace(/[\s\-_]/g, '');
  for (const [key, item] of Object.entries(STORE_CATALOG)) {
    if (key.toLowerCase().replace(/[\s\-_]/g, '') === simplified && item.file) {
      return item.file;
    }
    if (item.file && cleanSkinId(item.file).toLowerCase().replace(/[\s\-_]/g, '') === simplified) {
      return item.file;
    }
  }
  if (typeof skinId === 'string' && /\.glb$/i.test(skinId)) {
    const parts = skinId.trim().split(/[\/\\]/);
    return parts[parts.length - 1];
  }
  return STORE_CATALOG[MALE_STARTER_ID].file;
}

const SKIN_FACING_OFFSETS = {
  Casual_Character: 0,
  Casual_w: 0,
  Astronaut: 0
};

function getSkinFacingOffset(skinId) {
  if (!skinId) return 0;
  const clean = cleanSkinId(skinId);
  return SKIN_FACING_OFFSETS[clean] || 0;
}

function getCandidateSkinUrls(fileOrPath) {
  if (!fileOrPath) return ['/Skins/Players/Casual_Character.glb', '/Casual_Character.glb'];
  if (fileOrPath.startsWith('http://') || fileOrPath.startsWith('https://')) {
    return [fileOrPath];
  }
  const cleanParts = fileOrPath.trim().split(/[\/\\]/);
  let baseName = cleanParts[cleanParts.length - 1];
  if (!/\.glb$/i.test(baseName)) {
    const file = skinFileForId(baseName);
    if (file) baseName = file;
    else baseName += '.glb';
  }
  const urls = [];

  // If a specific absolute path was requested and ends with .glb, try that first
  if (fileOrPath.startsWith('/') && /\.glb$/i.test(fileOrPath)) {
    urls.push(fileOrPath);
  }

  // Priority 1: /Skins/Players/<file>.glb
  const standard = `/Skins/Players/${baseName}`;
  if (!urls.includes(standard)) urls.push(standard);

  // Priority 2: /<file>.glb (directly in public/)
  const root = `/${baseName}`;
  if (!urls.includes(root)) urls.push(root);

  // Priority 3: /public/Skins/Players/<file>.glb
  const pub = `/public/Skins/Players/${baseName}`;
  if (!urls.includes(pub)) urls.push(pub);

  return urls;
}

function skinUrlForFile(skinFile) {
  const candidates = getCandidateSkinUrls(skinFile);
  return candidates[0];
}

function loadSkinModel(skinFile) {
  const fileName = skinFileForId(skinFile);
  if (skinModelCache[fileName]) return Promise.resolve(skinModelCache[fileName]);
  if (skinModelPromises[fileName]) return skinModelPromises[fileName];

  const candidateUrls = getCandidateSkinUrls(skinFile || fileName);

  skinModelPromises[fileName] = new Promise((resolve, reject) => {
    let index = 0;
    function tryNext() {
      if (index >= candidateUrls.length) {
        delete skinModelPromises[fileName];
        reject(new Error(`[skin] Could not load model from candidate paths: ${candidateUrls.join(', ')}`));
        return;
      }
      const currentUrl = candidateUrls[index++];
      skinGLTFLoader.load(
        currentUrl,
        (gltf) => {
          gltf.__resolvedUrl = currentUrl;
          skinModelCache[fileName] = gltf;
          delete skinModelPromises[fileName];
          resolve(gltf);
        },
        undefined,
        () => {
          tryNext();
        }
      );
    }
    tryNext();
  });

  return skinModelPromises[fileName];
}

function instantiateSkinModel(gltf, url) {
  return new Promise((resolve, reject) => {
    try {
      if (SkeletonUtils && typeof SkeletonUtils.clone === 'function' && gltf && gltf.scene) {
        const clonedScene = SkeletonUtils.clone(gltf.scene);
        resolve({ scene: clonedScene, animations: gltf.animations || [] });
        return;
      }
    } catch (cloneErr) {
      console.warn(`[skin] SkeletonUtils.clone failed for ${url}, falling back to fresh GLTFLoader:`, cloneErr);
    }

    try {
      const activeUrl = (gltf && gltf.__resolvedUrl) || url;
      const loader = new GLTFLoader();
      loader.load(
        activeUrl,
        (freshGltf) => {
          resolve({ scene: freshGltf.scene, animations: freshGltf.animations || [] });
        },
        undefined,
        (err) => reject(err)
      );
    } catch (e) {
      reject(e);
    }
  });
}

function findClip(animations, keywords) {
  if (!Array.isArray(animations) || animations.length === 0) return null;
  for (const keyword of keywords) {
    const match = animations.find(
      (clip) => clip && typeof clip.name === 'string' && clip.name.toLowerCase().includes(keyword)
    );
    if (match) return match;
  }
  return null;
}

function setupCharacterAnimations(id, model, animations) {
  if (!animations || animations.length === 0) return;
  const playerRoot = playerMeshes[id];
  if (!playerRoot) return;

  const mixer = new THREE.AnimationMixer(model);
  const ud = playerRoot.userData;

  const idleClip = findClip(animations, ['idle', 'stand', 'breath']) || animations[0];
  const walkClip = findClip(animations, ['walk']) || idleClip;
  const runClip = findClip(animations, ['run', 'sprint', 'jog']) || walkClip;

  ud.idleAction = idleClip ? mixer.clipAction(idleClip) : null;
  ud.walkAction = walkClip ? mixer.clipAction(walkClip) : null;
  ud.runAction = runClip ? mixer.clipAction(runClip) : null;

  for (const action of [ud.idleAction, ud.walkAction, ud.runAction]) {
    if (!action) continue;
    action.setLoop(THREE.LoopRepeat, Infinity);
    action.clampWhenFinished = false;
  }

  const startAction = ud.idleAction || ud.walkAction || ud.runAction;
  if (startAction) {
    startAction.reset().play();
    ud.currentAction = startAction;
  }

  disposePlayerMixer(id);
  playerMixers[id] = mixer;
  ud.mixer = mixer;
}

function disposePlayerMixer(id) {
  const mixer = playerMixers[id];
  if (!mixer) return;
  try {
    mixer.stopAllAction();
    if (mixer.getRoot()) mixer.uncacheRoot(mixer.getRoot());
  } catch (e) {}
  delete playerMixers[id];
}

function updateCharacterAnimationState(group, speed) {
  const ud = group.userData;
  if (!ud || !ud.mixer) return;

  let target;
  if (speed >= CHARACTER_RUN_SPEED) target = ud.runAction || ud.walkAction || ud.idleAction;
  else if (speed >= CHARACTER_WALK_SPEED) target = ud.walkAction || ud.idleAction;
  else target = ud.idleAction || ud.walkAction;

  if (!target || target === ud.currentAction) return;

  target.reset();
  target.enabled = true;
  target.setEffectiveTimeScale(1);
  target.setEffectiveWeight(1);
  if (ud.currentAction) target.crossFadeFrom(ud.currentAction, CHARACTER_ANIM_FADE, false);
  target.play();
  ud.currentAction = target;
}

function attachSkinToPlayer(id, playerRoot, skinId) {
  if (!playerRoot || !playerRoot.userData) return;
  const file = skinFileForId(skinId);
  const ud = playerRoot.userData;
  const bodyContainer = ud.bodyContainer || playerRoot;

  if (ud.model && ud.skinFile === file) return;
  if (ud.pendingSkinFile === file) return;
  ud.pendingSkinFile = file;

  loadSkinModel(file)
    .then((gltf) => {
      if (playerMeshes[id] !== playerRoot || ud.pendingSkinFile !== file || ud.isDisguised) return;

      const activeUrl = (gltf && gltf.__resolvedUrl) || skinUrlForFile(file);
      return instantiateSkinModel(gltf, activeUrl).then((instantiated) => {
        if (playerMeshes[id] !== playerRoot || ud.pendingSkinFile !== file || ud.isDisguised) return;
        ud.pendingSkinFile = null;

        const model = instantiated.scene;
        model.updateMatrixWorld(true);

        const box = new THREE.Box3().setFromObject(model);
        const size = new THREE.Vector3();
        box.getSize(size);

        let rawHeight = size.y;
        if (!rawHeight || isNaN(rawHeight) || rawHeight < 0.001) {
          rawHeight = 1.8;
        }

        const targetHeight = CHARACTER_TARGET_HEIGHT;
        const scale = targetHeight / rawHeight;
        model.scale.setScalar(scale);
        model.updateMatrixWorld(true);

        const scaledBox = new THREE.Box3().setFromObject(model);
        const scaledCenter = new THREE.Vector3();
        scaledBox.getCenter(scaledCenter);

        model.position.set(-scaledCenter.x, -scaledBox.min.y, -scaledCenter.z);
        model.rotation.y = getSkinFacingOffset(skinId);
        model.updateMatrixWorld(true);

        model.traverse((child) => {
          if (child.isMesh || child.isSkinnedMesh) {
            child.visible = true;
            child.frustumCulled = false;
            child.castShadow = true;
            child.receiveShadow = true;
            if (child.material) {
              if (Array.isArray(child.material)) {
                child.material.forEach((mat) => {
                  mat.fog = true;
                  mat.depthWrite = true;
                });
              } else {
                child.material.fog = true;
                child.material.depthWrite = true;
              }
            }
          }
        });

        // Remove old model if present
        if (ud.model) {
          bodyContainer.remove(ud.model);
          disposeMeshHierarchy(ud.model);
          ud.model = null;
        }

        bodyContainer.add(model);
        ud.model = model;
        ud.skinFile = file;

        // Diagnostic log on success: print targetHeight and scale for verification
        console.log('[skin] loaded:', activeUrl, 'targetHeight:', targetHeight, 'scale:', scale);

        // ONLY remove or hide fallback body after .glb is attached
        if (ud.fallbackMesh) {
          bodyContainer.remove(ud.fallbackMesh);
          disposeMeshHierarchy(ud.fallbackMesh);
          ud.fallbackMesh = null;
        }

        setupCharacterAnimations(id, model, instantiated.animations);
        const handBone = findRightHandBone(model);
        if (handBone && ud.weaponHolder) {
          if (ud.weaponHolder.parent) ud.weaponHolder.parent.remove(ud.weaponHolder);
          handBone.add(ud.weaponHolder);
          ud.weaponHolder.position.set(0.04, 0.02, 0);
          ud.weaponHolder.rotation.set(0, 0, 0);
        }
        if (id === myId) {
          updateLocalFirstPersonWeaponModel();
        } else {
          updateRemotePlayerWeaponModel(id);
        }
      });
    })
    .catch((err) => {
      if (ud.pendingSkinFile === file) ud.pendingSkinFile = null;
      console.warn('[skin] failed:', file, err);
    });
}

async function loadMapModel(modelPath) {
  if (!modelPath) throw new Error('loadMapModel requires a modelPath');
  if (mapModelCache[modelPath]) return mapModelCache[modelPath];
  if (mapModelLoadPromises[modelPath]) return mapModelLoadPromises[modelPath];

  mapModelLoadPromises[modelPath] = new Promise((resolve, reject) => {
    const loader = new GLTFLoader();
    loader.load(modelPath, (gltf) => {
        const modelScene = gltf.scene;

        // Strip any lights/cameras accidentally exported inside the model.
        // Extra lights push the shader past WebGL uniform limits and crash it.
        const badNodes = [];
        modelScene.traverse((node) => {
          if (node.isLight || node.isCamera) {
            badNodes.push(node);
          }
          if (node.isMesh) {
            node.castShadow = true;
            node.receiveShadow = true;
          }
        });
        for (const node of badNodes) {
          if (node.parent) node.parent.remove(node);
        }

        const box = new THREE.Box3().setFromObject(modelScene);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);
        const offsetX = -center.x;
        const offsetY = -box.min.y;
        const offsetZ = -center.z;
        modelScene.position.set(offsetX, offsetY, offsetZ);
        modelScene.updateMatrixWorld(true);

        const normalizedBox = new THREE.Box3().setFromObject(modelScene);
        const normalizedSize = new THREE.Vector3();
        const normalizedCenter = new THREE.Vector3();
        normalizedBox.getSize(normalizedSize);
        normalizedBox.getCenter(normalizedCenter);

        const template = { scene: modelScene, size: normalizedSize, center: normalizedCenter };
        mapModelCache[modelPath] = template;
        resolve(template);
      }, undefined, (error) => {
        delete mapModelLoadPromises[modelPath];
        reject(error);
      });
  });

  return mapModelLoadPromises[modelPath];
}

function circleRectCollisionXZ(cx, cz, radius, rx, rz, rw, rh) {
  const closestX = Math.max(rx, Math.min(cx, rx + rw));
  const closestZ = Math.max(rz, Math.min(cz, rz + rh));
  const dx = cx - closestX;
  const dz = cz - closestZ;
  return dx * dx + dz * dz < radius * radius;
}

function wouldCollideXZ(x, z, radius) {
  const inLobby = (matchState === 'waiting') || (currentZone && (currentZone.id === LOBBY_AREA.id || currentZone.id === 'stagingLobby'));
  if (inLobby) {
    const trunkRadius = LOBBY_TRUNK_COLLISION_RADIUS;
    const minDist = trunkRadius + radius;
    const dx = x - LOBBY_COMPUTER_X;
    const dz = z - LOBBY_COMPUTER_Z;
    if (dx * dx + dz * dz < minDist * minDist) return true;

    for (let i = 0; i < lobbyObstacleColliders.length; i++) {
      const obs = lobbyObstacleColliders[i];
      const mDist = 4 + obs.radius;
      const ox = x - obs.x;
      const oz = z - obs.z;
      if (ox * ox + oz * oz < mDist * mDist) return true;
    }
  }
  for (const obj of map) {
    if (circleRectCollisionXZ(x, z, radius, obj.x, obj.y, obj.width, obj.height)) return true;
  }
  return false;
}

function constrainPosition(x, z, radius) {
  const minX = currentZone.minX + radius;
  const maxX = currentZone.maxX - radius;
  const minZ = currentZone.minZ + radius;
  const maxZ = currentZone.maxZ - radius;

  let newX = Math.max(minX, Math.min(maxX, x));
  let newZ = Math.max(minZ, Math.min(maxZ, z));

  // Solid cylindrical collision hitbox on lobby tree trunk & lobby obstacles (ONLY active while in lobby)
  const inLobby = (matchState === 'waiting') || (currentZone && (currentZone.id === LOBBY_AREA.id || currentZone.id === 'stagingLobby'));
  if (inLobby) {
    const trunkRadius = LOBBY_TRUNK_COLLISION_RADIUS; // solid cylinder tightly hugging trunk & inner roots
    const minDist = trunkRadius + radius;
    const cdx = newX - LOBBY_COMPUTER_X;
    const cdz = newZ - LOBBY_COMPUTER_Z;
    const distSq = cdx * cdx + cdz * cdz;
    if (distSq < minDist * minDist) {
      const dist = Math.sqrt(distSq) || 0.001;
      newX = LOBBY_COMPUTER_X + (cdx / dist) * minDist;
      newZ = LOBBY_COMPUTER_Z + (cdz / dist) * minDist;
    }

    const playerRadius = 4;
    for (let i = 0; i < lobbyObstacleColliders.length; i++) {
      const obs = lobbyObstacleColliders[i];
      const mDist = playerRadius + obs.radius;
      const ox = newX - obs.x;
      const oz = newZ - obs.z;
      const oDistSq = ox * ox + oz * oz;
      if (oDistSq < mDist * mDist) {
        const oDist = Math.sqrt(oDistSq) || 0.001;
        newX = obs.x + (ox / oDist) * mDist;
        newZ = obs.z + (oz / oDist) * mDist;
      }
    }
  }

  const pushOutAmount = 2;
  for (let attempts = 0; attempts < 10; attempts++) {
    let collided = false;
    for (const obj of (matchState === 'waiting' ? [] : map)) {
      if (newX > obj.x && newX < obj.x + obj.width && newZ > obj.y && newZ < obj.y + obj.height) {
        collided = true;
        const distLeft = newX - obj.x;
        const distRight = (obj.x + obj.width) - newX;
        const distTop = newZ - obj.y;
        const distBottom = (obj.y + obj.height) - newZ;
        const minDist = Math.min(distLeft, distRight, distTop, distBottom);
        if (minDist === distLeft) newX = obj.x - radius;
        else if (minDist === distRight) newX = obj.x + obj.width + radius;
        else if (minDist === distTop) newZ = obj.y - radius;
        else newZ = obj.y + obj.height + radius;
        continue;
      }

      const closestX = Math.max(obj.x, Math.min(newX, obj.x + obj.width));
      const closestZ = Math.max(obj.y, Math.min(newZ, obj.y + obj.height));
      const dx = newX - closestX;
      const dz = newZ - closestZ;
      const distSq = dx * dx + dz * dz;
      if (distSq < radius * radius) {
        collided = true;
        const dist = Math.sqrt(distSq) || 0.001;
        if (Math.abs(dx) > Math.abs(dz)) {
          newX += dx > 0 ? pushOutAmount : -pushOutAmount;
        } else {
          newZ += dz > 0 ? pushOutAmount : -pushOutAmount;
        }
      }
    }
    if (!collided) break;
  }

  // Re-verify trunk cylinder & obstacles & boundaries after pushout
  if (inLobby) {
    const trunkRadius = LOBBY_TRUNK_COLLISION_RADIUS;
    const minDist = trunkRadius + radius;
    const cdx = newX - LOBBY_COMPUTER_X;
    const cdz = newZ - LOBBY_COMPUTER_Z;
    const distSq = cdx * cdx + cdz * cdz;
    if (distSq < minDist * minDist) {
      const dist = Math.sqrt(distSq) || 0.001;
      newX = LOBBY_COMPUTER_X + (cdx / dist) * minDist;
      newZ = LOBBY_COMPUTER_Z + (cdz / dist) * minDist;
    }

    const playerRadius = 4;
    for (let i = 0; i < lobbyObstacleColliders.length; i++) {
      const obs = lobbyObstacleColliders[i];
      const mDist = playerRadius + obs.radius;
      const ox = newX - obs.x;
      const oz = newZ - obs.z;
      const oDistSq = ox * ox + oz * oz;
      if (oDistSq < mDist * mDist) {
        const oDist = Math.sqrt(oDistSq) || 0.001;
        newX = obs.x + (ox / oDist) * mDist;
        newZ = obs.z + (oz / oDist) * mDist;
      }
    }
  }

  newX = Math.max(minX, Math.min(maxX, newX));
  newZ = Math.max(minZ, Math.min(maxZ, newZ));
  return { x: newX, z: newZ };
}

function clearGroup(group) {
  while (group.children.length) {
    const obj = group.children.pop();
    if (obj.geometry) obj.geometry.dispose();
  }
}

function rebuildMapMeshes() {
  for (const m of mapMeshes) {
    mapGroup.remove(m.mesh);
    if (m.mesh.geometry) m.mesh.geometry.dispose();
  }
  mapMeshes.length = 0;

  const wallMat = new THREE.MeshStandardMaterial({ color: 0x5a5a5a, roughness: 0.85 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x7ec8f0, transparent: true, opacity: 0.35, roughness: 0.15, metalness: 0.1, side: THREE.DoubleSide });

  for (const obj of map) {
    if (obj.type === 'model') {
      const cached = obj.modelPath ? mapModelCache[obj.modelPath] : null;
      if (cached) {
        const instance = cached.scene.clone(true);
        const templateSize = cached.size;
        if (templateSize.x > 0) {
          const scaleFactor = obj.width / templateSize.x;
          instance.scale.set(scaleFactor, scaleFactor, scaleFactor);
        }
        instance.position.set(obj.x + obj.width / 2, 0, obj.y + obj.height / 2);
        instance.userData.type = 'model';
        instance.userData.modelPath = obj.modelPath;
        mapGroup.add(instance);
        mapMeshes.push({ mesh: instance, data: obj });
      } else if (obj.modelPath) {
        loadMapModel(obj.modelPath).then(() => rebuildMapMeshes()).catch(console.error);
      }
      continue;
    }

    if (obj.type === 'wall' || obj.type === 'glass') {
      const w = obj.width;
      const d = obj.height;
      const h = obj.type === 'glass' ? GLASS_HEIGHT : WALL_HEIGHT;
      const geo = new THREE.BoxGeometry(w, h, d);
      const meshMat = obj.type === 'glass' ? glassMat : wallMat;
      const mesh = new THREE.Mesh(geo, meshMat);
      mesh.position.set(obj.x + w / 2, h / 2, obj.y + d / 2);
      mesh.castShadow = obj.type === 'wall';
      mesh.receiveShadow = true;
      mesh.userData.type = obj.type;
      mapGroup.add(mesh);
      mapMeshes.push({ mesh, data: obj });
    }
  }
}

function rebuildPropMeshes() {
  for (const child of propGroup.children.slice()) propGroup.remove(child);
  propMeshes = [];

  if (!crateTemplate) return;
  const templateSize = crateTemplate.size;

  for (const p of props) {
    const w = p.width;
    const d = p.height;
    const h = PROP_HEIGHT;

    const crateInstance = crateTemplate.scene.clone(true);
    if (templateSize.x > 0) crateInstance.scale.x = w / templateSize.x;
    if (templateSize.y > 0) crateInstance.scale.y = h / templateSize.y;
    if (templateSize.z > 0) crateInstance.scale.z = d / templateSize.z;

    crateInstance.position.set(p.x + w / 2, 0, p.y + d / 2);
    crateInstance.userData.propId = p.id;
    propGroup.add(crateInstance);
    propMeshes.push(crateInstance);
  }
}

function resolvePlayerSkinId(player) {
  const fallbackStarter = (starterGender === 'female' || (player && player.gender === 'female')) ? FEMALE_STARTER_ID : MALE_STARTER_ID;
  if (!player) return (myEquippedSkin || defaultEquippedSkinId());
  if (player.id === myId && myEquippedSkin && STORE_CATALOG[myEquippedSkin]) {
    return myEquippedSkin;
  }
  let raw = (player.loadout && player.loadout.equippedSkin) || player.equippedSkin || player.skinId;
  const id = cleanSkinId(raw);
  if (!id) {
    return player.id === myId ? (myEquippedSkin || defaultEquippedSkinId()) : fallbackStarter;
  }
  if (id === 'default') return player.id === myId ? (myEquippedSkin || defaultEquippedSkinId()) : fallbackStarter;
  if (STORE_CATALOG[id]) return id;
  const simplified = id.toLowerCase().replace(/[\s\-_]/g, '');
  for (const [key, item] of Object.entries(STORE_CATALOG)) {
    if (key.toLowerCase().replace(/[\s\-_]/g, '') === simplified) return key;
    if (item.file && cleanSkinId(item.file).toLowerCase().replace(/[\s\-_]/g, '') === simplified) return key;
  }
  return player.id === myId ? (myEquippedSkin || defaultEquippedSkinId()) : fallbackStarter;
}

function resolveMeshColor(player) {
  const skin = resolvePlayerSkinId(player);
  if (player.role === 'hunter' && skin === 'shadowHunter') return STORE_CATALOG.shadowHunter.color;
  if ((player.role === 'prop' || player.role === 'waiting') && skin === 'steelProp') return STORE_CATALOG.steelProp.color;
  if (player.role === 'hunter') return 0xe74c3c;
  return 0x3498db;
}

function resolveDisguiseColor(player) {
  if (resolvePlayerSkinId(player) === 'steelProp') return STORE_CATALOG.steelProp.color;
  return 0x8b5a2b;
}

function createPropBoxMesh(player, skinId) {
  const prop = props.find((pp) => pp.id === player.propId);
  const w = prop ? prop.width : 40;
  const d = prop ? prop.height : 40;
  const boxColor = resolveDisguiseColor(player);
  const geo = new THREE.BoxGeometry(w, PROP_HEIGHT, d);
  const mat = new THREE.MeshStandardMaterial({
    color: boxColor,
    metalness: skinId === 'steelProp' ? 0.75 : 0.05,
    roughness: skinId === 'steelProp' ? 0.28 : 0.8
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = PROP_HEIGHT / 2;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.userData.disposableMaterial = true;
  return mesh;
}

// ===========================
// Prop Disguise & 3D Model Swapping System
// ===========================
const propDisguiseModelCache = new Map();
const propDisguiseModelPromises = new Map();
let propDisguiseGltfLoader = null;

function getPropDisguiseGltfLoader() {
  if (!propDisguiseGltfLoader) {
    propDisguiseGltfLoader = new GLTFLoader();
    try {
      const dracoLoader = new DRACOLoader();
      dracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.6/');
      propDisguiseGltfLoader.setDRACOLoader(dracoLoader);
    } catch (e) {}
  }
  return propDisguiseGltfLoader;
}

function loadPropDisguiseModel(modelPath) {
  if (!modelPath) return Promise.reject(new Error('No modelPath provided'));
  if (propDisguiseModelCache.has(modelPath)) {
    return Promise.resolve(propDisguiseModelCache.get(modelPath));
  }
  if (propDisguiseModelPromises.has(modelPath)) {
    return propDisguiseModelPromises.get(modelPath);
  }

  const promise = new Promise((resolve, reject) => {
    const loader = getPropDisguiseGltfLoader();
    loader.load(
      encodeURI(modelPath),
      (gltf) => {
        const scene = gltf.scene;
        const badNodes = [];
        scene.traverse((node) => {
          if (node.isLight || node.isCamera) badNodes.push(node);
          if (node.isMesh || node.isSkinnedMesh) {
            node.castShadow = true;
            node.receiveShadow = true;
            node.frustumCulled = false;
            if (node.material) {
              const mats = Array.isArray(node.material) ? node.material : [node.material];
              mats.forEach((m) => {
                m.fog = true;
                m.depthWrite = true;
              });
            }
          }
        });
        badNodes.forEach((node) => node.parent && node.parent.remove(node));
        propDisguiseModelCache.set(modelPath, scene);
        resolve(scene);
      },
      undefined,
      (err) => {
        propDisguiseModelPromises.delete(modelPath);
        reject(err);
      }
    );
  });

  propDisguiseModelPromises.set(modelPath, promise);
  return promise;
}

// --- Map Prop Size Inspection & Proportional Scaling ---
const mapPropSizes = new Map();

export function inspectMapPropSizes(mapScene) {
  if (!mapScene) return;
  const tempBox = new THREE.Box3();
  const tempSize = new THREE.Vector3();

  const patterns = [
    { key: '1grass', pattern: /^1grass(?![a-z]*set)/i },
    { key: '2grass', pattern: /^2grass(?![a-z]*set)/i },
    { key: '3grass', pattern: /^3grass(?![a-z]*set)/i },
    { key: '4grass', pattern: /^4grass(?![a-z]*set)/i },
    { key: '1grassmix', pattern: /1grassmix/i },
    { key: '1fence', pattern: /1fence/i },
    { key: 'bench1', pattern: /bench1/i },
    { key: 'bench2', pattern: /bench2/i },
    { key: 'broken_cart', pattern: /broken_cart/i },
    { key: 'cart', pattern: /(?<![a-z])cart(?![a-z]*set)/i },
    { key: 'small_table', pattern: /small_table|table_small/i },
    { key: 'table', pattern: /(?<!small_)table(?!_small)/i },
    { key: 'crate_of_carrots', pattern: /crate.*carrot/i },
    { key: 'crate_of_onions', pattern: /crate.*onion/i },
    { key: 'crate_of_potatoes', pattern: /crate.*potato/i },
    { key: 'crate_of_tomatoes', pattern: /crate.*tomato/i },
    { key: 'crate lettuce', pattern: /crate.*lettuce/i },
    { key: 'crate', pattern: /(?<![a-z])crate(?![a-z])/i },
    { key: 'barrel1', pattern: /barrel1/i },
    { key: 'barrel2', pattern: /barrel2/i },
    { key: 'barrel3', pattern: /barrel3/i },
    { key: 'barrel', pattern: /barrel/i },
    { key: 'wooden pallet', pattern: /wooden_pallet|wooden pallet/i },
    { key: 'pallet_broken', pattern: /pallet_broken|broken_pallet/i },
    { key: 'pallet', pattern: /pallet/i },
    { key: 'path_straight', pattern: /straight_path|path_straight/i },
    { key: 'rock_path_round_wide', pattern: /rock_path_round_wide/i },
    { key: 'rock_path_square_wide', pattern: /rock_path_square_wide/i },
    { key: 'stone_walkway', pattern: /stone_walkway|walkway/i },
    { key: 'wood_log', pattern: /wood_log|log/i },
    { key: 'treestump', pattern: /treestump|stump/i },
    { key: 'tree_branches', pattern: /tree_branches/i }
  ];

  mapScene.traverse((node) => {
    if (!node.name || (!node.isMesh && node.children.length > 3)) return;
    const name = node.name.toLowerCase();
    if (name.includes('pack') || name.includes('set') || name.includes('group')) return;

    for (const p of patterns) {
      if (p.pattern.test(name)) {
        if (!mapPropSizes.has(p.key)) {
          tempBox.setFromObject(node);
          tempBox.getSize(tempSize);
          if (tempSize.x > 0.1 && tempSize.y > 0.1 && tempSize.z > 0.1 && tempSize.y < 25 && Math.max(tempSize.x, tempSize.z) < 25) {
            mapPropSizes.set(p.key, tempSize.clone());
          }
        }
      }
    }
  });
  console.log(`[PropDisguise] Discovered ${mapPropSizes.size} prop size template(s) in oldCityCenterMap.glb`);
}
window.inspectMapPropSizes = inspectMapPropSizes;

// Hard per-category sanity clamps so no prop can ever become giant
export function getCategorySanityClamp(propName) {
  const clean = String(propName || '').trim().toLowerCase().replace(/[_-]/g, ' ');

  // Category A: Small ground props like grass, logs, rocks, paths (max height 2.5-4.5 units)
  if (
    clean.includes('grass') ||
    clean.includes('log') ||
    clean.includes('path') ||
    clean.includes('walkway') ||
    clean.includes('rock') ||
    clean.includes('leaf')
  ) {
    return {
      category: 'ground',
      minHeight: 0.2,
      maxHeight: 4.5,
      maxDim: 7.5,
      isFlat: clean.includes('path') || clean.includes('walkway') || clean.includes('leaf')
    };
  }

  // Category B: Crates, barrels, pallets, small tables (max height 4.5-7.5 units)
  if (
    clean.includes('crate') ||
    clean.includes('barrel') ||
    clean.includes('pallet') ||
    clean.includes('small table') ||
    clean.includes('small_table')
  ) {
    return {
      category: 'crate_barrel_pallet',
      minHeight: 1.0,
      maxHeight: 7.5,
      maxDim: 8.0,
      isFlat: clean.includes('pallet')
    };
  }

  // Category C: Benches, tables, fences, carts, tree stumps/branches (max height 6.0-12.0 units)
  return {
    category: 'large_prop',
    minHeight: 2.5,
    maxHeight: 12.0,
    maxDim: 16.0,
    isFlat: false
  };
}

// Calibrated map-proportional target dimensions (relative to the 13.2-unit tall player)
// All 30 props in Old City Center calibrated realistically
const DEFAULT_PROP_TARGET_SIZES = {
  // Small ground props (Category A: max height 2.5 - 4.5 units)
  '1grass':                 new THREE.Vector3(4.5, 3.5, 3.0),
  '1grassmix':              new THREE.Vector3(3.0, 2.8, 2.5),
  '2grass':                 new THREE.Vector3(3.5, 3.0, 3.0),
  '3grass':                 new THREE.Vector3(3.5, 3.2, 3.0),
  '4grass':                 new THREE.Vector3(3.5, 3.0, 3.0),
  '1leaf':                  new THREE.Vector3(1.5, 0.4, 1.5),
  'wood_log':               new THREE.Vector3(4.0, 2.2, 2.0),
  'path_straight':          new THREE.Vector3(6.0, 0.6, 6.0),
  'rock_path_round_wide':   new THREE.Vector3(6.5, 0.6, 6.5),
  'rock_path_square_wide':  new THREE.Vector3(6.5, 0.6, 6.5),
  'stone_walkway':          new THREE.Vector3(6.0, 0.6, 6.0),

  // Crates, barrels, pallets, small tables (Category B: max height 4.5 - 7.5 units)
  'barrel1':                new THREE.Vector3(3.8, 5.2, 3.8),
  'barrel2':                new THREE.Vector3(3.8, 5.2, 3.8),
  'barrel3':                new THREE.Vector3(3.8, 5.2, 3.8),
  'crate':                  new THREE.Vector3(4.0, 4.0, 4.0),
  'crate lettuce':          new THREE.Vector3(4.5, 3.0, 4.5),
  'crate of carrots':       new THREE.Vector3(5.0, 2.4, 5.0),
  'crate of onions':        new THREE.Vector3(5.0, 2.4, 5.0),
  'crate of potatoes':      new THREE.Vector3(5.0, 2.6, 5.0),
  'crate of tomatoes':      new THREE.Vector3(5.0, 2.4, 5.0),
  'wooden pallet':          new THREE.Vector3(6.5, 1.5, 6.5),
  'pallet_broken':          new THREE.Vector3(6.5, 1.5, 6.5),
  'small_table':            new THREE.Vector3(5.0, 6.2, 4.0),

  // Benches, tables, fences, carts, tree stumps/branches (Category C: max height 6.0 - 12.0 units)
  'bench1':                 new THREE.Vector3(14.0, 5.6, 4.6),
  'bench2':                 new THREE.Vector3(14.0, 5.6, 4.6),
  'table':                  new THREE.Vector3(12.0, 6.8, 7.5),
  'broken_cart':            new THREE.Vector3(14.0, 11.0, 14.0),
  'cart':                   new THREE.Vector3(14.0, 11.0, 14.0),
  '1fence':                 new THREE.Vector3(7.0, 7.5, 1.5),
  'treestump':              new THREE.Vector3(4.0, 3.8, 4.0),
  'tree_branches':          new THREE.Vector3(12.0, 3.5, 12.0)
};

export function getTargetPropSize(propName, unscaledSize) {
  if (!propName) return new THREE.Vector3(3.0, 4.0, 3.0);
  const clean = String(propName).trim().toLowerCase().replace(/[_-]/g, ' ');
  const compact = clean.replace(/\s+/g, '');

  let baseTarget = null;

  // 1. Check if directly discovered from oldCityCenterMap.glb
  for (const [key, size] of mapPropSizes.entries()) {
    const keyCompact = key.replace(/[\s_-]+/g, '');
    if (clean === key || compact === keyCompact || compact.includes(keyCompact) || keyCompact.includes(compact)) {
      baseTarget = size.clone();
      break;
    }
  }

  // 2. Check calibrated natural map-proportional table
  if (!baseTarget) {
    for (const [key, size] of Object.entries(DEFAULT_PROP_TARGET_SIZES)) {
      const keyCompact = key.replace(/[\s_-]+/g, '');
      if (clean === key || compact === keyCompact || compact.includes(keyCompact) || keyCompact.includes(compact)) {
        baseTarget = size.clone();
        break;
      }
    }
  }

  // 3. Fallback: keep natural height relative to 13.2 unit player
  if (!baseTarget) {
    const defaultHeight = Math.min(8.0, Math.max(2.5, (unscaledSize && unscaledSize.y) || 4.0));
    baseTarget = new THREE.Vector3((unscaledSize && unscaledSize.x) || 3.0, defaultHeight, (unscaledSize && unscaledSize.z) || 3.0);
  }

  // 4. Enforce hard per-category sanity clamps
  const clamp = getCategorySanityClamp(propName);
  baseTarget.y = Math.max(clamp.minHeight, Math.min(clamp.maxHeight, baseTarget.y));
  baseTarget.x = Math.min(clamp.maxDim, baseTarget.x);
  baseTarget.z = Math.min(clamp.maxDim, baseTarget.z);

  return baseTarget;
}

export function applyPlayerDisguise(playerObj, disguise, options = {}) {
  let id = null;
  let player = null;
  let playerRoot = null;

  if (typeof playerObj === 'string') {
    id = playerObj;
    player = players[id];
    playerRoot = playerMeshes[id];
  } else if (playerObj && playerObj.isObject3D) {
    playerRoot = playerObj;
    id = playerRoot.userData && playerRoot.userData.id;
    player = id ? players[id] : null;
  } else if (playerObj && typeof playerObj === 'object') {
    player = playerObj;
    id = player.id;
    playerRoot = id ? playerMeshes[id] : null;
  }

  if (!id && playerRoot && playerRoot.userData && playerRoot.userData.id) {
    id = playerRoot.userData.id;
  }

  const isMe = (id === myId);
  if (isMe && !player && players[myId]) {
    player = players[myId];
  }

  if (!playerRoot && id) {
    if (player) {
      playerRoot = getOrCreatePlayerMesh(id, player);
    } else if (isMe) {
      playerRoot = getOrCreatePlayerMesh(myId, players[myId] || { id: myId, role: 'prop', alive: true });
    }
  }

  // Dedicated disguise container THREE.Group on playerRoot
  let disguiseContainer = playerRoot ? (playerRoot.userData?.disguiseContainer || playerRoot.disguiseContainer) : null;
  if (playerRoot && !disguiseContainer) {
    disguiseContainer = new THREE.Group();
    disguiseContainer.name = `disguiseContainer_${id || 'unknown'}`;
    disguiseContainer.scale.set(1, 1, 1);
    disguiseContainer.frustumCulled = false;
    playerRoot.add(disguiseContainer);
    playerRoot.userData.disguiseContainer = disguiseContainer;
    playerRoot.disguiseContainer = disguiseContainer;
  }

  // Helper to remove and dispose ALL children of disguiseContainer
  function clearDisguiseContainer(container) {
    if (!container) return;
    while (container.children.length > 0) {
      const child = container.children[0];
      container.remove(child);
      disposeMeshHierarchy(child);
    }
  }

  // Legacy cleanup helper for direct children on playerRoot
  function cleanupExistingDisguiseMeshes(root) {
    if (!root) return;
    const toRemove = [];
    root.children.forEach((child) => {
      if (child === root.userData.disguiseMesh || (child.name && child.name.startsWith('disguiseMesh'))) {
        toRemove.push(child);
      }
    });
    toRemove.forEach((child) => {
      root.remove(child);
      disposeMeshHierarchy(child);
    });
    root.userData.disguiseMesh = null;
  }

  const targetPropName = (disguise && (disguise.propName || disguise.name)) ? (disguise.propName || disguise.name) : (typeof disguise === 'string' ? disguise : null);

  // Bug 1 Fix: Immediately return if targetPropName === playerObj.currentDisguiseName
  // so periodic server state ticks NEVER re-load or re-swap an already active disguise.
  const currentDisguise = (playerObj && typeof playerObj === 'object' && playerObj.currentDisguiseName !== undefined)
    ? playerObj.currentDisguiseName
    : (player?.currentDisguiseName ?? playerRoot?.currentDisguiseName ?? playerRoot?.userData?.currentDisguiseName ?? null);

  if (targetPropName && targetPropName === currentDisguise) {
    return;
  }

  const containerHasChildren = Boolean(
    (disguiseContainer && disguiseContainer.children && disguiseContainer.children.length > 0) ||
    (playerRoot?.disguiseContainer && playerRoot.disguiseContainer.children && playerRoot.disguiseContainer.children.length > 0) ||
    (playerObj?.disguiseContainer && playerObj.disguiseContainer.children && playerObj.disguiseContainer.children.length > 0)
  );

  if (!targetPropName && !currentDisguise && !containerHasChildren && (!playerRoot || (!playerRoot.userData?.disguiseMesh && !playerRoot.userData?.isDisguised))) {
    return;
  }

  // Increment disguiseLoadToken at the start of every change or clear
  const nextToken = ((playerObj?.disguiseLoadToken || player?.disguiseLoadToken || playerRoot?.userData?.disguiseLoadToken || 0) + 1);
  if (playerObj && typeof playerObj === 'object') playerObj.disguiseLoadToken = nextToken;
  if (player) player.disguiseLoadToken = nextToken;
  if (playerRoot) {
    playerRoot.disguiseLoadToken = nextToken;
    if (playerRoot.userData) playerRoot.userData.disguiseLoadToken = nextToken;
  }
  const capturedToken = nextToken;

  // 1. If disguise is null (round reset / respawn / disguise broken / revert to normal skin):
  if (!targetPropName) {
    if (playerObj && typeof playerObj === 'object') {
      playerObj.currentDisguiseName = null;
      playerObj.disguise = null;
      if (playerObj.disguiseContainer) {
        clearDisguiseContainer(playerObj.disguiseContainer);
      }
    }
    if (player) {
      player.currentDisguiseName = null;
      player.disguise = null;
      player.isProp = false;
      player.propId = null;
    }
    if (id && players[id]) {
      players[id].currentDisguiseName = null;
      players[id].disguise = null;
      players[id].isProp = false;
      players[id].propId = null;
    }
    if (isMe) {
      isDisguised = false;
      propTargetEyeHeight = STANDING_EYE_HEIGHT;
    }
    if (playerRoot) {
      playerRoot.currentDisguiseName = null;
      if (playerRoot.userData) {
        playerRoot.userData.isDisguised = false;
        playerRoot.userData.currentDisguiseName = null;
        playerRoot.userData.pendingDisguiseName = null;
      }

      clearDisguiseContainer(disguiseContainer);
      if (playerRoot.disguiseContainer && playerRoot.disguiseContainer !== disguiseContainer) {
        clearDisguiseContainer(playerRoot.disguiseContainer);
      }
      cleanupExistingDisguiseMeshes(playerRoot);

      // Restore normal character mesh (visible = true)
      const bodyContainer = playerRoot.userData.bodyContainer;
      if (bodyContainer) {
        bodyContainer.visible = isMe ? false : true;
        if (bodyContainer.userData.propMesh) {
          bodyContainer.remove(bodyContainer.userData.propMesh);
          disposeMeshHierarchy(bodyContainer.userData.propMesh);
          bodyContainer.userData.propMesh = null;
        }
      }
      if (playerRoot.userData.model) {
        playerRoot.userData.model.visible = true;
      }
      if (playerRoot.userData.fallbackMesh) {
        playerRoot.userData.fallbackMesh.visible = true;
      }
      if (!isMe && playerRoot && (!playerRoot.userData.model && !playerRoot.userData.fallbackMesh)) {
        const targetPl = player || (id ? players[id] : null);
        const skinId = resolvePlayerSkinId(targetPl);
        const fallback = buildProceduralCharacter(targetPl, skinId, false);
        if (bodyContainer) bodyContainer.add(fallback);
        playerRoot.userData.fallbackMesh = fallback;
        attachSkinToPlayer(id, playerRoot, skinId);
      }
      if (playerRoot.userData.badge && playerRoot.userData.badge.sprite) {
        playerRoot.userData.badge.sprite.visible = !isMe && Boolean(!player || player.alive !== false);
      }
      if (isMe) {
        playerRoot.visible = false;
        updateLocalFirstPersonWeaponModel();
      } else {
        playerRoot.visible = Boolean(!player || player.alive !== false);
        playerRoot.frustumCulled = false;
        if (playerRoot.userData && playerRoot.userData.weaponHolder) {
          playerRoot.userData.weaponHolder.visible = true;
          updateRemotePlayerWeaponModel(id);
        }
      }
    }
    return;
  }

  // 2. Disguise object is provided:
  let modelPath = disguise.modelPath;
  if (!modelPath && targetPropName) {
    const found = (currentDisguiseProps || []).find((p) => p && p.name && p.name.toLowerCase() === targetPropName.toLowerCase()) ||
                  DEFAULT_FALLBACK_DISGUISE_PROPS.find((p) => p && p.name && p.name.toLowerCase() === targetPropName.toLowerCase());
    if (found) modelPath = found.modelPath;
  }

  if (!modelPath) {
    console.warn('[applyPlayerDisguise] Missing modelPath for prop:', targetPropName);
    return;
  }

  if (playerObj && typeof playerObj === 'object') playerObj.currentDisguiseName = targetPropName;
  if (player) {
    player.currentDisguiseName = targetPropName;
    player.disguise = {
      propName: targetPropName,
      modelPath,
      hitbox: disguise.hitbox || null
    };
    player.isProp = true;
    player.propId = targetPropName;
  }

  if (!playerRoot) return;

  playerRoot.currentDisguiseName = targetPropName;
  if (playerRoot.userData) {
    playerRoot.userData.currentDisguiseName = targetPropName;
    playerRoot.userData.pendingDisguiseName = targetPropName;
    playerRoot.userData.isDisguised = true;
  }

  loadPropDisguiseModel(modelPath).then((template) => {
    // Check if the captured token still matches playerObj.disguiseLoadToken; if not, discard immediately
    const activeToken = (playerObj && typeof playerObj === 'object' && playerObj.disguiseLoadToken !== undefined)
      ? playerObj.disguiseLoadToken
      : (player?.disguiseLoadToken ?? playerRoot?.userData?.disguiseLoadToken);

    if (activeToken !== capturedToken) {
      return; // Discard stale load so it never overwrites a newer disguise
    }

    if (!playerRoot) return;

    // Hide normal character mesh (visible = false)
    const bodyContainer = playerRoot.userData.bodyContainer;
    if (bodyContainer) {
      bodyContainer.visible = false;
    }
    if (playerRoot.userData.weaponHolder) {
      playerRoot.userData.weaponHolder.visible = false;
    }
    if (playerRoot.userData.model) {
      playerRoot.userData.model.visible = false;
    }
    if (playerRoot.userData.fallbackMesh) {
      playerRoot.userData.fallbackMesh.visible = false;
    }
    if (playerRoot.userData.badge && playerRoot.userData.badge.sprite) {
      playerRoot.userData.badge.sprite.visible = false;
    }

    // Before attaching a new model, remove and dispose ALL children of disguiseContainer
    clearDisguiseContainer(disguiseContainer);
    cleanupExistingDisguiseMeshes(playerRoot);
    if (bodyContainer && bodyContainer.userData.propMesh) {
      bodyContainer.remove(bodyContainer.userData.propMesh);
      disposeMeshHierarchy(bodyContainer.userData.propMesh);
      bodyContainer.userData.propMesh = null;
    }

    // Attach clone of chosen .glb model inside disguiseContainer
    const disguiseMesh = template.clone(true);
    disguiseMesh.name = `disguiseMesh_${targetPropName}`;
    disguiseMesh.traverse((child) => {
      if (child.isMesh || child.isSkinnedMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
        child.frustumCulled = false;
      }
    });

    // 1. Measure raw unscaled template box & max dimension
    disguiseMesh.scale.set(1, 1, 1);
    disguiseMesh.position.set(0, 0, 0);
    disguiseMesh.updateMatrixWorld(true);

    const unscaledBox = new THREE.Box3().setFromObject(disguiseMesh);
    const unscaledSize = new THREE.Vector3();
    unscaledBox.getSize(unscaledSize);
    const rawMaxDim = Math.max(unscaledSize.x, unscaledSize.y, unscaledSize.z);

    // 2. Find target size & enforce category sanity clamps
    const targetSize = getTargetPropSize(targetPropName, unscaledSize);
    const clamp = getCategorySanityClamp(targetPropName);

    // 3. Derive scale factor
    let scaleFactor = 1.0;
    if (clamp.isFlat) {
      const unscaledHoriz = Math.max(unscaledSize.x, unscaledSize.z);
      const targetHoriz = Math.max(targetSize.x, targetSize.z);
      scaleFactor = targetHoriz / Math.max(0.001, unscaledHoriz);
    } else if (unscaledSize.y > 0.001 && targetSize.y > 0.001) {
      scaleFactor = targetSize.y / unscaledSize.y;
    } else {
      scaleFactor = targetSize.x / Math.max(0.001, unscaledSize.x);
    }

    // Hard per-category sanity clamps so no prop can ever become giant
    if (rawMaxDim * scaleFactor > clamp.maxDim) {
      scaleFactor = clamp.maxDim / Math.max(0.001, rawMaxDim);
    }
    if (unscaledSize.y * scaleFactor > clamp.maxHeight) {
      scaleFactor = clamp.maxHeight / Math.max(0.001, unscaledSize.y);
    }
    if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) scaleFactor = 1.0;

    disguiseMesh.scale.set(scaleFactor, scaleFactor, scaleFactor);
    disguiseMesh.updateMatrixWorld(true);

    // 4. Recalculate THREE.Box3 after scaling, center horizontally and keep bottom flush on ground (y = 0)
    const scaledBox = new THREE.Box3().setFromObject(disguiseMesh);
    const scaledCenter = new THREE.Vector3();
    scaledBox.getCenter(scaledCenter);

    disguiseMesh.position.set(-scaledCenter.x, -scaledBox.min.y, -scaledCenter.z);
    disguiseMesh.updateMatrixWorld(true);

    const finalBox = new THREE.Box3().setFromObject(disguiseMesh);
    const finalSize = new THREE.Vector3();
    finalBox.getSize(finalSize);

    disguiseContainer.add(disguiseMesh);
    playerRoot.userData.disguiseMesh = disguiseMesh;

    // Tight invisible collider matching the scaled disguise mesh's exact world-space THREE.Box3
    const colliderGeo = new THREE.BoxGeometry(
      Math.max(0.1, finalSize.x),
      Math.max(0.1, finalSize.y),
      Math.max(0.1, finalSize.z)
    );
    const colliderMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
    const disguiseCollider = new THREE.Mesh(colliderGeo, colliderMat);
    disguiseCollider.name = `disguiseCollider_${targetPropName}`;
    disguiseCollider.position.set(0, finalSize.y / 2, 0);
    disguiseCollider.userData.isDisguiseCollider = true;
    disguiseContainer.add(disguiseCollider);
    playerRoot.userData.disguiseCollider = disguiseCollider;
    playerRoot.userData.disguiseBox = finalBox;

    playerRoot.userData.isDisguised = true;
    playerRoot.userData.currentDisguiseName = targetPropName;
    playerRoot.userData.pendingDisguiseName = null;

    if (isMe) {
      isDisguised = true;
      if (fpsWeaponGroup) fpsWeaponGroup.visible = false;
      playerRoot.visible = true;

      // Bug 3: Set camera eye height to roughly 85% of object height, min 2.0, max STANDING_EYE_HEIGHT
      const rawEyeHeight = finalSize.y * 0.85;
      propTargetEyeHeight = Math.max(2.0, Math.min(STANDING_EYE_HEIGHT, rawEyeHeight));

      const groundY = (typeof smoothedFloorHeight === 'number') ? (smoothedFloorHeight + jumpOffset) : 0;
      playerRoot.position.set(localX, groundY, localZ);
      camera.getWorldDirection(tmpDir);
      playerRoot.rotation.y = Math.atan2(tmpDir.x, tmpDir.z);

      // Final accurate hitbox measured from scaled THREE.Box3
      const hitbox = {
        width: Math.round(finalSize.x * 100) / 100,
        height: Math.round(finalSize.y * 100) / 100,
        depth: Math.round(finalSize.z * 100) / 100
      };

      // Bug 1 & Bug 4: ONLY emit to server if triggered by user action (Right-Click)
      if (options && options.emitSocket && socket && hasJoined) {
        socket.emit('propDisguise', {
          propName: targetPropName,
          hitbox
        });
      }

      if (players[myId]) {
        players[myId].disguise = {
          propName: targetPropName,
          modelPath,
          hitbox
        };
        players[myId].isProp = true;
        players[myId].propId = targetPropName;
      }
    } else {
      playerRoot.visible = Boolean(player && player.alive);
    }
  }).catch((err) => {
    if (playerRoot.userData) playerRoot.userData.pendingDisguiseName = null;
    console.error(`[applyPlayerDisguise] Failed to load prop model "${modelPath}":`, err);
  });
}
window.applyPlayerDisguise = applyPlayerDisguise;

export function revertToNormalSkin() {
  if (!hasJoined || myRole !== 'prop' || !amAlive) return;
  const isCurrentlyDisguised = isDisguised || Boolean(players[myId]?.currentDisguiseName) || Boolean(players[myId]?.disguise);
  if (!isCurrentlyDisguised) return;

  applyPlayerDisguise(myId, null);
  if (socket) {
    socket.emit('propDisguise', { propName: null });
  }
}
window.revertToNormalSkin = revertToNormalSkin;

function getOrCreatePlayerMesh(id, player) {
  let playerRoot = playerMeshes[id];
  const isMe = id === myId;

  if (player) {
    if (player.currentDisguiseName === undefined) player.currentDisguiseName = (player.disguise && player.disguise.propName) || null;
    if (player.disguiseLoadToken === undefined) player.disguiseLoadToken = 0;
  }

  const disguised = Boolean(player.disguise || (player.isProp && player.propId));
  const skinId = resolvePlayerSkinId(player);
  const wantsCharacter = !disguised;

  if (!isMe && (!playerRoot || playerRoot.userData.lastLoggedSkin !== skinId)) {
    console.log('[skin-sync]', player.username, 'equippedSkin:', player.equippedSkin);
  }

  if (!playerRoot) {
    playerRoot = new THREE.Group();
    playerRoot.name = `playerRoot_${id}`;
    playerRoot.scale.set(1, 1, 1);
    playerRoot.frustumCulled = false;
    playerRoot.userData.id = id;
    playerRoot.userData.isCharacter = wantsCharacter;
    playerRoot.userData.isDisguised = disguised;
    playerRoot.userData.currentDisguiseName = player?.currentDisguiseName || null;
    playerRoot.userData.disguiseLoadToken = player?.disguiseLoadToken || 0;
    playerRoot.currentDisguiseName = playerRoot.userData.currentDisguiseName;
    playerRoot.disguiseLoadToken = playerRoot.userData.disguiseLoadToken;
    playerRoot.userData.skinFile = null;
    playerRoot.userData.pendingSkinFile = null;
    playerRoot.userData.model = null;
    playerRoot.userData.fallbackMesh = null;
    playerRoot.userData.speed = 0;
    playerRoot.userData.lastPos = null;
    playerRoot.userData.lastPosTime = performance.now();
    playerRoot.userData.initializedPos = false;
    playerRoot.userData.lastLoggedSkin = skinId;

    // Dedicated disguise container THREE.Group on playerRoot
    const disguiseContainer = new THREE.Group();
    disguiseContainer.name = `disguiseContainer_${id}`;
    disguiseContainer.scale.set(1, 1, 1);
    disguiseContainer.frustumCulled = false;
    playerRoot.add(disguiseContainer);
    playerRoot.userData.disguiseContainer = disguiseContainer;
    playerRoot.disguiseContainer = disguiseContainer;

    // bodyContainer holds ONLY the active skin .glb, procedural fallback body, or prop box
    const bodyContainer = new THREE.Group();
    bodyContainer.name = `bodyContainer_${id}`;
    bodyContainer.scale.set(1, 1, 1);
    bodyContainer.frustumCulled = false;
    playerRoot.add(bodyContainer);
    playerRoot.userData.bodyContainer = bodyContainer;

    const weaponHolder = new THREE.Group();
    weaponHolder.name = `weaponHolder_${id}`;
    weaponHolder.position.set(0.28, 0.95, 0.15);
    weaponHolder.visible = !disguised && !isMe;
    bodyContainer.add(weaponHolder);
    playerRoot.userData.weaponHolder = weaponHolder;

    // Overhead name badge for remote players (child Sprite of playerRoot)
    if (!isMe) {
      const badge = createPlayerBadge(player.username || player.displayName || 'Survivor', player.role);
      if (badge) {
        playerRoot.add(badge.sprite);
        playerRoot.userData.badge = badge;
      }
    }

    if (disguised) {
      const fallback = buildProceduralCharacter(player, skinId, player.role === 'hunter');
      fallback.visible = false;
      bodyContainer.add(fallback);
      playerRoot.userData.fallbackMesh = fallback;
      if (player.disguise) {
        applyPlayerDisguise(playerRoot, player.disguise);
      } else {
        const propBox = createPropBoxMesh(player, skinId);
        bodyContainer.add(propBox);
        bodyContainer.userData.propMesh = propBox;
      }
    } else {
      const fallback = buildProceduralCharacter(player, skinId, player.role === 'hunter');
      bodyContainer.add(fallback);
      playerRoot.userData.fallbackMesh = fallback;
    }

    playerMeshes[id] = playerRoot;
    if (scene) {
      scene.add(playerRoot);
    } else if (playerGroup) {
      playerGroup.add(playerRoot);
    }
  } else {
    // Ensure playerRoot is attached directly to scene
    if (scene && playerRoot.parent !== scene) {
      if (playerRoot.parent) playerRoot.parent.remove(playerRoot);
      scene.add(playerRoot);
    }

    const ud = playerRoot.userData;
    const bodyContainer = ud.bodyContainer || playerRoot;
    playerRoot.scale.set(1, 1, 1);
    if (bodyContainer) bodyContainer.scale.set(1, 1, 1);

    if (ud.isDisguised !== disguised) {
      ud.isDisguised = disguised;
      ud.isCharacter = wantsCharacter;

      disposePlayerMixer(id);
      if (ud.model) {
        bodyContainer.remove(ud.model);
        disposeMeshHierarchy(ud.model);
        ud.model = null;
      }
      if (ud.fallbackMesh) {
        bodyContainer.remove(ud.fallbackMesh);
        disposeMeshHierarchy(ud.fallbackMesh);
        ud.fallbackMesh = null;
      }
      if (bodyContainer.userData.propMesh) {
        bodyContainer.remove(bodyContainer.userData.propMesh);
        disposeMeshHierarchy(bodyContainer.userData.propMesh);
        bodyContainer.userData.propMesh = null;
      }
      if (playerRoot.userData.disguiseMesh) {
        playerRoot.remove(playerRoot.userData.disguiseMesh);
        disposeMeshHierarchy(playerRoot.userData.disguiseMesh);
        playerRoot.userData.disguiseMesh = null;
      }
      ud.skinFile = null;
      ud.pendingSkinFile = null;

      if (disguised) {
        const fallback = buildProceduralCharacter(player, skinId, player.role === 'hunter');
        fallback.visible = false;
        bodyContainer.add(fallback);
        ud.fallbackMesh = fallback;
        if (player.disguise) {
          applyPlayerDisguise(playerRoot, player.disguise);
        } else {
          const propBox = createPropBoxMesh(player, skinId);
          bodyContainer.add(propBox);
          bodyContainer.userData.propMesh = propBox;
        }
      } else {
        const fallback = buildProceduralCharacter(player, skinId, player.role === 'hunter');
        bodyContainer.add(fallback);
        ud.fallbackMesh = fallback;
      }
    } else if (disguised && player.disguise) {
      const currentOrPending = playerRoot.userData.pendingDisguiseName || playerRoot.userData.currentDisguiseName;
      const targetDisguise = player.disguise.propName || player.disguise.name;
      if (!playerRoot.userData.disguiseMesh || currentOrPending !== targetDisguise) {
        applyPlayerDisguise(playerRoot, player.disguise);
      }
    } else if (disguised && bodyContainer.userData.propMesh) {
      const boxColor = resolveDisguiseColor(player);
      if (bodyContainer.userData.propMesh.material && bodyContainer.userData.propMesh.material.color) {
        bodyContainer.userData.propMesh.material.color.setHex(boxColor);
      }
    }
  }

  // Update badge content & visibility
  if (!isMe) {
    if (!playerRoot.userData.badge) {
      const badge = createPlayerBadge(player.username || player.displayName || 'Survivor', player.role);
      if (badge) {
        playerRoot.add(badge.sprite);
        playerRoot.userData.badge = badge;
      }
    } else {
      updatePlayerBadge(playerRoot.userData.badge, player.username || player.displayName || 'Survivor', player.role);
    }

    if (playerRoot.userData.badge && playerRoot.userData.badge.sprite) {
      playerRoot.userData.badge.sprite.visible = !disguised && Boolean(player.alive);
    }
  }

  playerRoot.userData.lastLoggedSkin = skinId;
  if (wantsCharacter) {
    attachSkinToPlayer(id, playerRoot, skinId);
  }

  if (isMe) {
    playerRoot.visible = Boolean(playerRoot.userData.isDisguised);
  } else {
    playerRoot.visible = Boolean(player.alive);
    playerRoot.frustumCulled = false;
  }

  return playerRoot;
}

function removePlayerMesh(id) {
  const playerRoot = playerMeshes[id];
  if (!playerRoot) return;
  disposePlayerMixer(id);
  if (playerRoot.parent) {
    playerRoot.parent.remove(playerRoot);
  } else if (scene) {
    scene.remove(playerRoot);
  }
  playerRoot.traverse((node) => {
    if (node.isMesh || node.isSkinnedMesh) {
      if (node.geometry) node.geometry.dispose();
      if (node.userData && node.userData.disposableMaterial && node.material) {
        node.material.dispose();
      }
    }
  });
  if (playerRoot.userData && playerRoot.userData.badge && playerRoot.userData.badge.texture) {
    playerRoot.userData.badge.texture.dispose();
  }
  delete playerMeshes[id];
}

function updatePlayerMeshes() {
  const aliveIds = new Set(Object.keys(players));
  for (const id of Object.keys(playerMeshes)) {
    if (!aliveIds.has(id)) removePlayerMesh(id);
  }

  const nowMs = performance.now();

  for (const [id, player] of Object.entries(players)) {
    const isMe = id === myId;
    let px, pz;
    if (isMe) {
      px = localX;
      pz = localZ;
    } else {
      px = player.x;
      pz = player.z;
    }

    const playerRoot = getOrCreatePlayerMesh(id, player);
    if (!player.alive) {
      playerRoot.visible = false;
      continue;
    }

    if (isMe) {
      const groundY = (typeof smoothedFloorHeight === 'number') ? (smoothedFloorHeight + jumpOffset) : Math.max(0, camera.position.y - getCurrentEyeHeight());
      playerRoot.position.set(px, groundY, pz);
      camera.getWorldDirection(tmpDir);
      playerRoot.rotation.y = Math.atan2(tmpDir.x, tmpDir.z);
      playerRoot.visible = Boolean(playerRoot.userData.isDisguised);
      updateLocalFirstPersonWeaponModel();
      continue;
    }

    playerRoot.visible = true;
    playerRoot.frustumCulled = false;
    updateRemotePlayerWeaponModel(id);

    // Ground height: match prop disguise eye height if disguised, else standing eye height
    const eyeH = player.disguise ? Math.max(2.0, Math.min(PLAYER_EYE_HEIGHT, (player.disguise.hitbox?.height || 5.0) * 0.85)) : PLAYER_EYE_HEIGHT;
    const rawY = typeof player.y === 'number' ? player.y : eyeH;
    const targetGroundY = Math.max(0, rawY - eyeH);
    const targetYaw = (typeof player.yaw === 'number') ? player.yaw : ((typeof player.rotation === 'number') ? player.rotation : (playerRoot.rotation.y || 0));

    const ud = playerRoot.userData;

    if (!ud.initializedPos) {
      playerRoot.position.set(px, targetGroundY, pz);
      playerRoot.rotation.y = targetYaw;
      ud.initializedPos = true;
    }

    if (ud.isCharacter) {
      if (ud.lastPos) {
        const dtSec = Math.max(0.001, (nowMs - ud.lastPosTime) / 1000);
        const inst = Math.hypot(px - ud.lastPos.x, pz - ud.lastPos.z) / dtSec;
        ud.speed = (ud.speed || 0) * 0.6 + inst * 0.4;
      } else {
        ud.speed = 0;
      }
      ud.lastPos = { x: px, z: pz };
      ud.lastPosTime = nowMs;

      playerRoot.position.x = THREE.MathUtils.lerp(playerRoot.position.x, px, 0.35);
      playerRoot.position.y = THREE.MathUtils.lerp(playerRoot.position.y, targetGroundY, 0.35);
      playerRoot.position.z = THREE.MathUtils.lerp(playerRoot.position.z, pz, 0.35);

      let rotDiff = targetYaw - playerRoot.rotation.y;
      while (rotDiff < -Math.PI) rotDiff += Math.PI * 2;
      while (rotDiff > Math.PI) rotDiff -= Math.PI * 2;
      playerRoot.rotation.y += rotDiff * 0.35;

      // Animate procedural limb swinging if fallback is active
      if (ud.fallbackMesh && ud.fallbackMesh.userData && ud.fallbackMesh.userData.animateWalk) {
        ud.fallbackMesh.userData.animateWalk(nowMs * 0.008, ud.speed > CHARACTER_WALK_SPEED);
      }
    } else {
      playerRoot.position.x = THREE.MathUtils.lerp(playerRoot.position.x, px, 0.35);
      playerRoot.position.y = THREE.MathUtils.lerp(playerRoot.position.y, targetGroundY, 0.35);
      playerRoot.position.z = THREE.MathUtils.lerp(playerRoot.position.z, pz, 0.35);
      playerRoot.rotation.y = targetYaw;
    }

    // Overhead badge update
    if (ud.badge) {
      updatePlayerBadge(ud.badge, player.username || player.displayName || 'Survivor', player.role);
      if (ud.badge.sprite) {
        ud.badge.sprite.visible = !player.isProp && !ud.isDisguised && Boolean(player.alive);
      }
    }
  }
}

function updatePlayerAnimations(dt) {
  for (const [id, mesh] of Object.entries(playerMeshes)) {
    if (!mesh.userData || !mesh.userData.isCharacter) continue;
    const mixer = playerMixers[id];
    if (!mixer) continue;
    updateCharacterAnimationState(mesh, mesh.userData.speed || 0);
    mixer.update(dt);
  }
}

function getNpcRemainingHits(npc) {
  if (!npc) return GHOUL_MAX_HITS;
  const max = typeof npc.maxHits === 'number' ? npc.maxHits : GHOUL_MAX_HITS;
  const taken = typeof npc.hitsTaken === 'number' ? npc.hitsTaken : 0;
  return Math.max(0, max - taken);
}

function repaintNpcHealthBar(ctx, hits) {
  const W = 256, H = 64;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#1a1a1a';
  ctx.fillRect(0, 0, W, H);
  const inset = 4, gap = 3, top = 8, bottom = 8;
  const barW = W - inset * 2;
  const cellW = (barW - gap * (GHOUL_MAX_HITS - 1)) / GHOUL_MAX_HITS;
  const cellH = H - top - bottom;

  for (let i = 0; i < GHOUL_MAX_HITS; i++) {
    const x = inset + i * (cellW + gap);
    ctx.fillStyle = i < hits ? '#00cc00' : '#ff0000';
    ctx.fillRect(x, top, cellW, cellH);
    if (i < hits) {
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillRect(x, top, cellW, cellH * 0.35);
    }
  }
}

function updateNPCMeshes() {
  if (!ghoulTemplate) return;

  const activeNPCIds = new Set(Object.keys(npcs));
  for (const id of Object.keys(npcMeshes)) {
    if (!activeNPCIds.has(id)) {
      const deadMesh = npcMeshes[id];
      playerGroup.remove(deadMesh);
      delete npcMeshes[id];

      const mixer = npcMixers[id];
      if (mixer) {
        mixer.stopAllAction();
        mixer.uncacheRoot(deadMesh);
        delete npcMixers[id];
      }
    }
  }

  for (const [id, npc] of Object.entries(npcs)) {
    let mesh = npcMeshes[id];

    if (!mesh) {
      mesh = SkeletonUtils.clone(ghoulTemplate.scene);
      mesh.scale.set(12, 12, 12);
      mesh.traverse((node) => {
        if (node.isMesh || node.isSkinnedMesh) {
          node.castShadow = true;
          node.receiveShadow = true;
          node.frustumCulled = false;
        }
      });
      mesh.userData.id = id;

      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 64;
      const ctx = canvas.getContext('2d');
      repaintNpcHealthBar(ctx, GHOUL_MAX_HITS);

      const texture = new THREE.CanvasTexture(canvas);
      texture.needsUpdate = true;
      const material = new THREE.SpriteMaterial({ map: texture });
      const sprite = new THREE.Sprite(material);

      sprite.position.set(0, 2.3, 0);
      sprite.scale.set(1.5, 0.4, 1);
      mesh.add(sprite);

      mesh.userData.healthCtx = ctx;
      mesh.userData.healthTexture = texture;
      mesh.userData.lastHits = GHOUL_MAX_HITS;

      if (ghoulTemplate.animations && ghoulTemplate.animations.length > 0) {
        const mixer = new THREE.AnimationMixer(mesh);
        const walkAction = mixer.clipAction(ghoulTemplate.animations[6]);
        const runAction = mixer.clipAction(ghoulTemplate.animations[5]);
        const heavyBreatheAction = mixer.clipAction(ghoulTemplate.animations[4]);
        const slowBreatheAction = mixer.clipAction(ghoulTemplate.animations[3]);
        const deathAction = mixer.clipAction(ghoulTemplate.animations[1]);

        if (deathAction) {
          deathAction.setLoop(THREE.LoopOnce);
          deathAction.clampWhenFinished = true;
        }

        mesh.userData.walkAction = walkAction;
        mesh.userData.runAction = runAction;
        mesh.userData.heavyBreatheAction = heavyBreatheAction;
        mesh.userData.slowBreatheAction = slowBreatheAction;
        mesh.userData.deathAction = deathAction;

        if (walkAction) {
          walkAction.play();
          mesh.userData.currentAction = walkAction;
          mesh.userData.activeAction = walkAction;
        }
        npcMixers[id] = mixer;
      }

      npcMeshes[id] = mesh;
      playerGroup.add(mesh);
    }

    const ud = mesh.userData;
    const hits = getNpcRemainingHits(npc);
    if (ud.lastHits !== hits) {
      if (ud.healthCtx) {
        repaintNpcHealthBar(ud.healthCtx, hits);
        ud.healthTexture.needsUpdate = true;
      }
      ud.lastHits = hits;
    }

    const y = typeof npc.y === 'number' ? npc.y : 0;
    if (ud.prevServer) {
      const px = npc.x - ud.prevServer.x;
      const pz = npc.z - ud.prevServer.z;
      const nowMs = performance.now();
      const dtSec = Math.max(0.001, (nowMs - ud.prevServerTime) / 1000);
      const instSpeed = Math.hypot(px, pz) / dtSec;
      ud.serverSpeed = (ud.serverSpeed || 0) * 0.6 + instSpeed * 0.4;
    }
    ud.prevServer = { x: npc.x, z: npc.z };
    ud.prevServerTime = performance.now();
    ud.targets = ud.targets || { x: 0, y: 0, z: 0 };
    ud.targets.x = npc.x;
    ud.targets.y = y;
    ud.targets.z = npc.z;

    if (!ud.initialized) {
      mesh.position.set(npc.x, y, npc.z);
      ud.initialized = true;
    }
  }
}

function updateNpcVisuals(dt) {
  let anyNpcChasing = false; // Aggregated every frame; drives the screech state-change triggers below.
  for (const id of Object.keys(npcMeshes)) {
    const mesh = npcMeshes[id];
    const ud = mesh.userData;
    const t = ud.targets;
    if (!t) continue;

    const lerpFactor = 1 - Math.exp(-NPC_POS_LERP_SPEED * dt);
    mesh.position.x = THREE.MathUtils.lerp(mesh.position.x, t.x, lerpFactor);
    mesh.position.y = THREE.MathUtils.lerp(mesh.position.y, t.y, lerpFactor);
    mesh.position.z = THREE.MathUtils.lerp(mesh.position.z, t.z, lerpFactor);

    const dx = t.x - mesh.position.x;
    const dz = t.z - mesh.position.z;
    if (dx * dx + dz * dz > NPC_FACE_MIN_DIST_SQ) {
      npcScratch.set(t.x, mesh.position.y, t.z);
      mesh.lookAt(npcScratch);
    }

    if (ud.isDead) continue;
    const npc = npcs[id];
    const state = String(npc ? (npc.state || npc.mode || npc.aiState || '') : '').toLowerCase().trim();

    // True while this skeleton NPC is actively targeting/chasing the player.
    const isChasingPlayer = state === 'chasing' || state === 'chase' || (!state && npc && (npc.chasing === true || npc.chase === true || npc.aggro === true));
    if (isChasingPlayer) anyNpcChasing = true;

    let targetAction = ud.walkAction;
    let fadeDuration = 0.2;

    if (isChasingPlayer) {
      targetAction = ud.runAction || ud.walkAction;
      fadeDuration = 0.2;
    } else if (state === 'exhausted_heavy' || state === 'exhaustedheavy') {
      targetAction = ud.heavyBreatheAction || ud.walkAction;
      fadeDuration = 0.3;
    } else if (state === 'exhausted_slow' || state === 'exhaustedslow') {
      targetAction = ud.slowBreatheAction || ud.walkAction;
      fadeDuration = 0.3;
    } else if (state === 'patrolling' || state === 'patrol' || state === 'returning' || state === 'return') {
      targetAction = ud.walkAction;
      fadeDuration = 0.2;
    }

    ud.activeAction = targetAction;
    if (ud.attacking) continue;

    if (targetAction && targetAction !== ud.currentAction) {
      const prevAction = ud.currentAction;
      targetAction.reset();
      targetAction.enabled = true;
      targetAction.setEffectiveTimeScale(1.0);
      targetAction.setEffectiveWeight(1.0);
      if (prevAction) {
        targetAction.crossFadeFrom(prevAction, fadeDuration, false);
      }
      targetAction.play();
      ud.currentAction = targetAction;
    }
  }

  // --- Skeleton screech state-change triggers (audio only; no AI/gameplay changes) ---
  // anyNpcChasing aggregates every live skeleton, so the run screech fires exactly
  // once when the FIRST skeleton starts chasing, and the rest screech fires exactly
  // once when the LAST skeleton stops chasing and returns to its resting/idle state.
  if (anyNpcChasing && !skeletonWasChasing) {
    // Skeleton just started chasing the player!
    skeletonWasChasing = true;
    if (screechRunReady && screechRunSound) {
      if (screechRunSound.isPlaying) screechRunSound.stop();
      try { screechRunSound.play(); } catch (e) {}
    }
  } else if (!anyNpcChasing && skeletonWasChasing) {
    // Skeleton stopped chasing and is going back to rest/idle!
    skeletonWasChasing = false;
    if (screechRestReady && screechRestSound) {
      if (screechRestSound.isPlaying) screechRestSound.stop();
      try { screechRestSound.play(); } catch (e) {}
    }
  }
}

function updateLootMeshes() {
  const activeLootIds = new Set(Object.keys(lootDrops));
  for (const id of Object.keys(lootMeshes)) {
    if (!activeLootIds.has(id)) {
      const deadMesh = lootMeshes[id];
      scene.remove(deadMesh);
      if (deadMesh.geometry) deadMesh.geometry.dispose();
      if (deadMesh.material) deadMesh.material.dispose();
      delete lootMeshes[id];
    }
  }

  for (const [id, loot] of Object.entries(lootDrops)) {
    let mesh = lootMeshes[id];
    if (!mesh) {
      const geo = new THREE.CylinderGeometry(5, 5, 1.5, 16);
      geo.rotateX(Math.PI / 2);
      const mat = new THREE.MeshStandardMaterial({ color: 0xffd700, metalness: 0.8, roughness: 0.2 });
      mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
      lootMeshes[id] = mesh;
    }
    mesh.position.x = loot.x;
    mesh.position.z = typeof loot.z === 'number' ? loot.z : loot.y;
  }
}

function spawnTracer(data) {
  if (!data || !tracerGroup) return;
  const s = data.start;
  const e = data.end;
  if (!s || !e) return;

  const start = new THREE.Vector3(s.x, s.y, s.z);
  const end = new THREE.Vector3(e.x, e.y, e.z);
  const delta = end.clone().sub(start);
  const length = delta.length();
  if (!Number.isFinite(length) || length < 0.001) return;

  const isKnife = data.kind === 'knife';
  const isHit = data.hitType === 'player' || data.hitType === 'npc';
  let color = 0xffe27a; 
  if (isHit) color = 0xff9d45; 
  if (isKnife) color = 0x9fd8ff; 

  const equippedModel = data.weaponId ? STORE_CATALOG[data.weaponId] : null;
  if (equippedModel && typeof equippedModel.tracer === 'number') {
    color = equippedModel.tracer;
  }

  const thickness = TRACER_RADIUS * (data.weaponType === 'secondary' ? 0.7 : 1);
  const geometry = new THREE.CylinderGeometry(thickness * 0.35, thickness, length, 6, 1, true);
  const material = new THREE.MeshBasicMaterial({
    color, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.copy(start).addScaledVector(delta, 0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize());
  mesh.renderOrder = 5;
  tracerGroup.add(mesh);
  tracers.push({ mesh, geometry, material, bornAt: performance.now() });
}

function updateTracers() {
  if (tracers.length === 0) return;
  const now = performance.now();
  for (let i = tracers.length - 1; i >= 0; i--) {
    const tracer = tracers[i];
    const life = (now - tracer.bornAt) / TRACER_LIFETIME_MS;
    if (life >= 1) {
      tracerGroup.remove(tracer.mesh);
      tracer.geometry.dispose();
      tracer.material.dispose();
      tracers.splice(i, 1);
      continue;
    }
    tracer.material.opacity = 1 - life;
    const squash = 1 - life * 0.25;
    tracer.mesh.scale.set(squash, 1, squash);
  }
}

function clearTracers() {
  if (!tracerGroup) return;
  for (const tracer of tracers) {
    tracerGroup.remove(tracer.mesh);
    tracer.geometry.dispose();
    tracer.material.dispose();
  }
  tracers.length = 0;
}

function showMainMenuRoot() {
  deathScreen.classList.add('hidden');
  hideMatchOver();
  closeHostSettings();
  mainMenu.classList.remove('hidden');
  if (menuButtonsZones) menuButtonsZones.classList.add('hidden');
  if (menuButtonsRoot) menuButtonsRoot.classList.remove('hidden');
  hideHud();
  if (crosshair) crosshair.classList.add('hidden');
  if (roomCodeBar) roomCodeBar.classList.add('hidden');
  if (copyRoomCodeBtn) copyRoomCodeBtn.classList.add('hidden');
  if (lobbyRoom) lobbyRoom.classList.add('hidden');
  if (lobbyPanel) lobbyPanel.classList.add('hidden');
  if (lockHint) lockHint.classList.add('hidden');
  if (controls) controls.unlock();
  if (window.__gameMusicController) window.__gameMusicController.syncState();
}

function hideMainMenu() {
  mainMenu.classList.add('hidden');
  if (window.__gameMusicController) window.__gameMusicController.syncState();
}

function showDeathScreen() {
  deathScreen.classList.remove('hidden');
  if (crosshair) crosshair.classList.add('hidden');
  if (lockHint) lockHint.classList.add('hidden');
  if (controls) controls.unlock();

  const respawnBtn = document.getElementById('btn-respawn');
  if (respawnBtn) {
    respawnBtn.disabled = true;
    let count = 5;
    respawnBtn.textContent = 'Respawning in ' + count + '...';
    if (window.respawnCountdown) clearInterval(window.respawnCountdown);
    window.respawnCountdown = setInterval(() => {
      count--;
      if (count <= 0) {
        clearInterval(window.respawnCountdown);
        window.respawnCountdown = null;
        respawnBtn.disabled = false;
        respawnBtn.textContent = 'Respawn';
      } else {
        respawnBtn.textContent = 'Respawning in ' + count + '...';
      }
    }, 1000);
  }
}

function hideDeathScreen() {
  deathScreen.classList.add('hidden');
  if (window.respawnCountdown) {
    clearInterval(window.respawnCountdown);
    window.respawnCountdown = null;
  }
  const respawnBtn = document.getElementById('btn-respawn');
  if (respawnBtn) {
    respawnBtn.disabled = false;
    respawnBtn.textContent = 'Respawn';
  }
}

function showHud() {
  hudHint.classList.remove('hidden');
  hudRoleDisplay.classList.remove('hidden');
  hudLeaderboard.classList.remove('hidden');
  if (minimapCanvas) minimapCanvas.classList.remove('hidden');
  if (matchTimerEl) matchTimerEl.classList.remove('hidden');
  if (crosshair && controls && controls.isLocked) crosshair.classList.remove('hidden');
  updateHealthDisplay();
  updateWeaponHud();
  updateRoleDisplay();
  updateTimerDisplay();
  updateLobbyUi();
  updateDisguiseHotbarVisibility();
}

function hideHud() {
  hudHint.classList.add('hidden');
  hudRoleDisplay.classList.add('hidden');
  hudLeaderboard.classList.add('hidden');
  if (minimapCanvas) minimapCanvas.classList.add('hidden');
  if (hudHealthBar) hudHealthBar.classList.add('hidden');
  if (matchTimerEl) matchTimerEl.classList.add('hidden');
  if (crosshair) crosshair.classList.add('hidden');
  if (lockHint) lockHint.classList.add('hidden');
  if (weaponHud) weaponHud.classList.add('hidden');
  if (healProgressContainer) healProgressContainer.classList.add('hidden');
  if (roomCodeBar) roomCodeBar.classList.add('hidden');
  if (copyRoomCodeBtn) copyRoomCodeBtn.classList.add('hidden');
  if (lobbyRoom) lobbyRoom.classList.add('hidden');
  updateDisguiseHotbarVisibility();
}

function updateLobbyUi() {
  const waiting = matchState === 'waiting';
  if (lobbyPanel) lobbyPanel.classList.toggle('hidden', !waiting);
  if (lobbyStatus && waiting) {
    if (isPrivateRoom) {
      lobbyStatus.textContent = isRoomHost
        ? 'Waiting for players — start the match when ready.'
        : 'Waiting for the Host to start the match…';
    } else {
      lobbyStatus.textContent = Object.keys(players).length < 2
        ? 'Waiting for at least 2 players…'
        : `Match starts in ${formatTime(timeLeft)}`;
    }
  }
  if (startMatchBtn) startMatchBtn.classList.toggle('hidden', !(waiting && isPrivateRoom && isRoomHost));

  const showRoomCode = waiting && isPrivateRoom && hasJoined && !!currentRoomCode;
  if (roomCodeBar) {
    if (showRoomCode) setRoomCodeHudText(currentRoomCode);
    else setRoomCodeHudText(null);
    roomCodeBar.classList.toggle('hidden', !showRoomCode);
  }
  if (copyRoomCodeBtn) copyRoomCodeBtn.classList.toggle('hidden', !showRoomCode);
  if (lobbyRoom) lobbyRoom.classList.toggle('hidden', !(waiting && hasJoined));
  if (window.__gameMusicController) window.__gameMusicController.syncState();
}

function setRoomCodeHudText(code) {
  if (!roomCodeSmallText) return;
  if (!code) {
    roomCodeSmallText.textContent = '';
    return;
  }
  roomCodeSmallText.innerHTML = `ROOM: <span class="rc-code"></span>`;
  const codeSpan = roomCodeSmallText.querySelector('.rc-code');
  if (codeSpan) codeSpan.textContent = code;
}

function isInputOrModalActive() {
  const activeEl = document.activeElement;
  if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable)) {
    return true;
  }
  const store = document.getElementById('storeOverlay');
  if (store && !store.classList.contains('hidden')) return true;
  const pause = document.getElementById('pauseMenuOverlay');
  if (pause && !pause.classList.contains('hidden')) return true;
  const settings = document.getElementById('settingsModalOverlay');
  if (settings && !settings.classList.contains('hidden')) return true;
  const hostSettings = document.getElementById('hostSettingsOverlay');
  if (hostSettings && !hostSettings.classList.contains('hidden')) return true;
  const auth = document.getElementById('authOverlay');
  if (auth && !auth.classList.contains('hidden')) return true;
  const starter = document.getElementById('starterOverlay');
  if (starter && !starter.classList.contains('hidden')) return true;
  const mainMenu = document.getElementById('main-menu');
  if (mainMenu && !mainMenu.classList.contains('hidden')) return true;
  const deathScreen = document.getElementById('death-screen');
  if (deathScreen && !deathScreen.classList.contains('hidden')) return true;
  return false;
}

function triggerPropHeal() {
  if (!socket || !hasJoined || matchState !== 'playing' || !amAlive) return;
  if (myRole !== 'prop') return;
  if (myHealth >= 100) return;
  if (myIsPropHealing) return;
  if (myHealCooldownRemaining > 0) return;
  if (isInputOrModalActive()) return;

  socket.emit('requestPropHeal');
}

function updateHealStatusHud() {
  if (!amAlive || (myRole !== 'prop' && myRole !== 'hunter') || matchState === 'waiting') {
    if (propHealIndicator) propHealIndicator.classList.add('hidden');
    if (hunterRegenIcon) hunterRegenIcon.classList.add('hidden');
    if (hudHealthBar) hudHealthBar.classList.remove('healing-pulse');
    return;
  }

  if (myRole === 'hunter') {
    if (propHealIndicator) propHealIndicator.classList.add('hidden');
    if (myIsPassiveHealing) {
      if (hudHealthBar) hudHealthBar.classList.add('healing-pulse');
      if (hunterRegenIcon) hunterRegenIcon.classList.remove('hidden');
    } else {
      if (hudHealthBar) hudHealthBar.classList.remove('healing-pulse');
      if (hunterRegenIcon) hunterRegenIcon.classList.add('hidden');
    }
  } else if (myRole === 'prop') {
    if (hunterRegenIcon) hunterRegenIcon.classList.add('hidden');
    if (propHealIndicator) propHealIndicator.classList.remove('hidden');

    const now = performance.now();
    const isInterrupted = now < healInterruptedUntil;

    if (myIsPropHealing) {
      if (hudHealthBar) hudHealthBar.classList.add('healing-pulse');
      if (propHealStatusText) {
        propHealStatusText.className = 'prop-heal-status-active';
        propHealStatusText.textContent = 'Healing...';
        propHealStatusText.style.opacity = '1';
      }
    } else {
      if (hudHealthBar) hudHealthBar.classList.remove('healing-pulse');
      if (propHealStatusText) {
        if (isInterrupted) {
          propHealStatusText.className = 'prop-heal-status-interrupted';
          propHealStatusText.textContent = 'Heal interrupted!';
          propHealStatusText.style.opacity = '1';
        } else if (myHealCooldownRemaining > 0) {
          propHealStatusText.className = 'prop-heal-status-cooldown';
          propHealStatusText.textContent = `Heal: ${myHealCooldownRemaining}s`;
          propHealStatusText.style.opacity = '1';
        } else {
          propHealStatusText.className = 'prop-heal-status-ready';
          propHealStatusText.innerHTML = '<kbd>[H]</kbd> Heal';
          propHealStatusText.style.opacity = myHealth >= 100 ? '0.55' : '1';
        }
      }
    }
  }
}

function updateHealthDisplay() {
  if (!hudHealthFill || !hudHealthText || !hudHealthBar) return;
  if (amAlive && (myRole === 'prop' || myRole === 'hunter')) {
    hudHealthBar.classList.remove('hidden');
    const pct = Math.max(0, Math.min(100, myHealth));
    hudHealthFill.style.width = pct + '%';
    hudHealthText.textContent = Math.round(pct).toString();
    if (pct > 60) hudHealthFill.style.background = '#2ecc71';
    else if (pct > 30) hudHealthFill.style.background = '#f39c12';
    else hudHealthFill.style.background = '#e74c3c';
    updateHealStatusHud();
  } else {
    hudHealthBar.classList.add('hidden');
    if (propHealIndicator) propHealIndicator.classList.add('hidden');
    if (hunterRegenIcon) hunterRegenIcon.classList.add('hidden');
  }
}

function updateRoleDisplay() {
  if (!hudRoleDisplay) return;
  if (matchState === 'waiting') {
    hudRoleDisplay.textContent = 'You are: Staging';
  } else if (!amAlive) {
    hudRoleDisplay.textContent = 'You are: Eliminated';
  } else {
    hudRoleDisplay.textContent = `You are: ${myRole === 'hunter' ? 'Hunter' : 'Prop'}`;
  }
}

function updateLobbyStats() {
  const totalEl = document.getElementById('lobby-total');
  const huntersEl = document.getElementById('lobby-hunters');
  const propsEl = document.getElementById('lobby-props');
  if (!totalEl || !huntersEl || !propsEl) return;
  let total = 0, hunters = 0, propsCount = 0;
  for (const id in players) {
    total++;
    if (players[id].role === 'hunter') hunters++;
    else if (players[id].role === 'prop') propsCount++;
  }
  totalEl.textContent = `Total Players: ${total}`;
  huntersEl.textContent = `Hunters: ${hunters}`;
  propsEl.textContent = `Props: ${propsCount}`;
}

function renderLeaderboardInto(listElement, entries) {
  if (!listElement) return;
  if (!entries || entries.length === 0) {
    listElement.innerHTML = '<li class="lb-empty">No scores yet</li>';
    return;
  }
  listElement.innerHTML = entries.map((entry, index) => {
    const isMe = entry.id === myId;
    const roleLabel = entry.role === 'hunter' ? 'Hunter' : 'Prop';
    const statusLabel = entry.alive ? '' : ' (out)';
    const display = entry.displayName || entry.name || (entry.id ? entry.id.slice(0, 5) : 'Guest');
    return `
      <li class="${isMe ? 'lb-me' : ''}">
        <span class="lb-rank">${index + 1}.</span>
        <span class="lb-name">${isMe ? ('You (' + display + ')') : display}</span>
        <span class="lb-role lb-role-${entry.role}">${roleLabel}${statusLabel}</span>
        <span class="lb-score">${entry.score}</span>
      </li>
    `;
  }).join('');
}

function renderLeaderboard(entries) {
  lastLeaderboardEntries = entries || [];
  renderLeaderboardInto(document.getElementById('leaderboardList'), lastLeaderboardEntries);
  renderLeaderboardInto(document.getElementById('deathLeaderboardList'), lastLeaderboardEntries);
}

function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return String(m).padStart(2, '0') + ':' + String(rem).padStart(2, '0');
}

function updateMapInfo() {
  if (!mapInfoEl) return;
  if (matchState === 'waiting') {
    mapInfoEl.textContent = `Map: ${lobbyMapName}  ·  Time: ${Math.round(selectedTimeLimit / 60)} min`;
  } else {
    const zoneName = currentZone && currentZone.name ? currentZone.name : 'Unknown District';
    mapInfoEl.textContent = `Mimic's Edge: Echoes of Ghost Town — ${worldWidth}x${worldHeight} — ${zoneName}`;
  }
}

function updateTimerDisplay() {
  if (!matchTimerEl) return;
  matchTimerEl.textContent = matchState === 'waiting' && isPrivateRoom ? 'WAITING' : formatTime(timeLeft);
  if (timeLeft <= 60 && matchState === 'playing') matchTimerEl.classList.add('timer-warning');
  else matchTimerEl.classList.remove('timer-warning');
}

function startIntermissionCountdown(seconds) {
  if (intermissionCountdownInterval) {
    clearInterval(intermissionCountdownInterval);
    intermissionCountdownInterval = null;
  }
  intermissionSeconds = seconds || 10;
  if (matchOverCountdown) {
    matchOverCountdown.textContent = `Returning to Lobby in ${intermissionSeconds}...`;
    matchOverCountdown.classList.remove('hidden');
  }
  intermissionCountdownInterval = setInterval(() => {
    intermissionSeconds--;
    if (matchOverCountdown) {
      matchOverCountdown.textContent = intermissionSeconds > 0 ? `Returning to Lobby in ${intermissionSeconds}...` : 'Returning to Lobby...';
    }
    if (intermissionSeconds <= 0) {
      clearInterval(intermissionCountdownInterval);
      intermissionCountdownInterval = null;
    }
  }, 1000);
}

function stopIntermissionCountdown() {
  if (intermissionCountdownInterval) {
    clearInterval(intermissionCountdownInterval);
    intermissionCountdownInterval = null;
  }
  if (matchOverCountdown) matchOverCountdown.classList.add('hidden');
}

function showMatchOver(winner, leaderboardEntries, intermissionSecs) {
  if (!matchOverOverlay || !matchOverTitle) return;
  const isProps = (winner === 'PROPS' || winner === 'PROPS WIN');
  matchOverTitle.textContent = isProps ? 'PROPS WIN' : 'HUNTERS WIN';
  matchOverTitle.className = isProps ? 'props-win' : 'hunters-win';
  
  startIntermissionCountdown(intermissionSecs || 10);
  
  if (matchOverSubtitle) {
    if (isPrivateRoom) matchOverSubtitle.textContent = 'Waiting for Host to start next round...';
    else matchOverSubtitle.textContent = 'New match starting automatically...';
  }

  const listEl = document.getElementById('matchOverLeaderboardList');
  if (listEl) {
    if (Array.isArray(leaderboardEntries) && leaderboardEntries.length > 0) {
      listEl.innerHTML = leaderboardEntries.map((entry, idx) => {
        const roleLabel = entry.role ? (entry.role === 'prop' ? 'Prop' : 'Hunter') : '';
        const nameStr = entry.displayName || entry.name || ((entry.id && typeof entry.id === 'string') ? entry.id.substring(0, 6) : 'Unknown');
        return `<li><span class="lb-rank">#${idx + 1}</span><span class="lb-name">${nameStr}</span><span class="lb-score">${entry.score || 0}</span><span class="lb-role">${roleLabel}</span></li>`;
      }).join('');
    } else {
      listEl.innerHTML = '<li class="lb-empty">No scores yet</li>';
    }
  }

  matchOverOverlay.classList.remove('hidden');
  matchOverOverlay.style.pointerEvents = 'auto';
  matchState = 'ended';
  if (matchTimerEl) matchTimerEl.classList.add('hidden');
}

function hideMatchOver() {
  stopIntermissionCountdown();
  if (matchOverOverlay) {
    matchOverOverlay.classList.add('hidden');
    matchOverOverlay.style.pointerEvents = 'none';
  }
}

function hideLoadingOverlay() {
  if (loadingOverlay) loadingOverlay.style.display = 'none';
}

function showLoadingError(error) {
  console.error(error);
  if (loadingOverlay) {
    loadingOverlay.textContent = 'Failed to load game assets. Please refresh the page.';
    loadingOverlay.classList.add('loading-error');
  }
}

function joinGame(options) {
  if (!socket || hasJoined) return;
  hasJoined = true;
  hideJoinError();
  const opts = { ...(options || {}) };

  if (opts.matchType === 'private' && !opts.roomCode) {
    opts.zone = opts.zone || 'oldCityCenter';
    opts.timeLimit = opts.timeLimit || DEFAULT_PRIVATE_TIME_LIMIT;
  }

  opts.playerId = persistentPlayerId;
  const starterId = guaranteedStarterSkinId();
  opts.starterSkin = starterId;
  const savedSkin = isRegistered ? readSavedEquippedSkin() : null;
  let activeSkin = isRegistered ? (myLoadout.equippedSkin || myEquippedSkin || savedSkin || starterId) : starterId;
  if (!isRegistered || (!STARTER_SKIN_IDS.includes(activeSkin) && !myInventory.includes(activeSkin))) {
    if (!isRegistered) activeSkin = starterId;
  }
  opts.equippedSkin = activeSkin;
  opts.skinId = activeSkin;
  opts.gender = starterGender || (starterId === FEMALE_STARTER_ID ? 'female' : 'male');
  opts.isRegistered = isRegistered;
  socket.emit('joinGame', opts);
  if (opts.matchType === 'private' && !opts.roomCode) {
    socket.emit('createRoom', opts);
  } else if (opts.roomCode) {
    socket.emit('joinRoom', opts);
  }
  hideMainMenu();
  hideDeathScreen();
  hideMatchOver();
  showHud();
  if (lockHint && !controls.isLocked) {
    lockHint.classList.remove('hidden');
  }
  if (window.__gameMusicController) window.__gameMusicController.syncState();
}

function createRoom(options) {
  const starterId = guaranteedStarterSkinId();
  const savedSkin = isRegistered ? readSavedEquippedSkin() : null;
  const activeSkin = isRegistered ? (myLoadout.equippedSkin || myEquippedSkin || savedSkin || starterId) : starterId;
  const opts = Object.assign({
    matchType: 'private',
    zone: 'oldCityCenter',
    timeLimit: DEFAULT_PRIVATE_TIME_LIMIT,
    roomCode: null,
    equippedSkin: activeSkin,
    skinId: activeSkin,
    isRegistered: isRegistered
  }, options || {});
  joinGame(opts);
}

function joinRoom(roomCode) {
  const starterId = guaranteedStarterSkinId();
  const savedSkin = isRegistered ? readSavedEquippedSkin() : null;
  const activeSkin = isRegistered ? (myLoadout.equippedSkin || myEquippedSkin || savedSkin || starterId) : starterId;
  joinGame({
    matchType: 'private',
    zone: null,
    roomCode: roomCode,
    equippedSkin: activeSkin,
    skinId: activeSkin,
    isRegistered: isRegistered
  });
}

function showJoinError(message) {
  if (!joinErrorEl) return;
  joinErrorEl.textContent = message || 'Could not join that match.';
  joinErrorEl.classList.remove('hidden');
}

function hideJoinError() {
  if (joinErrorEl) joinErrorEl.classList.add('hidden');
}

function openHostSettings() {
  if (!hostSettingsOverlay || hostSettingsOpen) return;
  hostSettingsOpen = true;
  if (controls && controls.isLocked) controls.unlock();
  syncHostSettingsSelects();
  hostSettingsOverlay.classList.remove('hidden');
  if (lobbyComputerHint) lobbyComputerHint.classList.add('hidden');
  if (crosshair) crosshair.classList.add('hidden');
  if (lockHint) lockHint.classList.add('hidden');
}

function closeHostSettings() {
  hostSettingsOpen = false;
  if (hostSettingsOverlay) hostSettingsOverlay.classList.add('hidden');
  if (lobbyComputerHint) lobbyComputerHint.classList.add('hidden');
  if (crosshair) crosshair.classList.toggle('hidden', !(controls && controls.isLocked));
  if (lockHint) lockHint.classList.toggle('hidden', Boolean(controls && controls.isLocked));
}

function syncHostSettingsSelects() {
  if (settingsZoneSelect) settingsZoneSelect.value = roomSettingsZoneId;
  if (settingsTimeSelect) settingsTimeSelect.value = String(selectedTimeLimit);
  const hunterSelect = document.getElementById('settingsHunterFogSelect');
  const propSelect = document.getElementById('settingsPropFogSelect');
  if (hunterSelect && window.__activeHunterFog) hunterSelect.value = String(window.__activeHunterFog);
  if (propSelect && window.__activePropFog) propSelect.value = String(window.__activePropFog);
}

function updateLobbyComputerInteraction() {
  const dist = Math.hypot(localX - LOBBY_COMPUTER_X, localZ - LOBBY_COMPUTER_Z);
  const near = Boolean(hasJoined && myIsHost && !hostSettingsOpen && dist <= LOBBY_COMPUTER_INTERACT_DISTANCE);

  let isHovered = false;
  if (camera && lobbyComputerGroup && near) {
    const hoverRay = new THREE.Raycaster();
    hoverRay.setFromCamera({ x: 0, y: 0 }, camera);
    const hits = hoverRay.intersectObject(lobbyComputerGroup, true);
    if (hits.length > 0) {
      isHovered = true;
    }
  }
  lobbyModelHovered = isHovered;

  if (near === nearLobbyComputer) return;
  nearLobbyComputer = near;
  if (lobbyComputerHint) lobbyComputerHint.classList.toggle('hidden', !near);
}

const btnPlayGlobal = document.getElementById('btn-play-global');
if (btnPlayGlobal) {
  btnPlayGlobal.addEventListener('click', () => {
    if (menuButtonsRoot) menuButtonsRoot.classList.add('hidden');
    if (menuButtonsZones) menuButtonsZones.classList.remove('hidden');
  });
}

const btnCreatePrivate = document.getElementById('btn-create-private');
if (btnCreatePrivate) {
  btnCreatePrivate.addEventListener('click', () => {
    joinGame({ matchType: 'private', zone: 'oldCityCenter', timeLimit: DEFAULT_PRIVATE_TIME_LIMIT, roomCode: null });
  });
}

const zoneButtons = document.querySelectorAll('#menu-buttons-zones .zone-btn');
zoneButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const clickedZone = btn.dataset.zone || btn.getAttribute('data-zone') || 'oldCityCenter';
    joinGame({ matchType: 'global', zone: clickedZone });
  });
});

const btnZonesBackEl = document.getElementById('btn-zones-back');
if (btnZonesBackEl) {
  btnZonesBackEl.addEventListener('click', () => {
    if (menuButtonsZones) menuButtonsZones.classList.add('hidden');
    if (menuButtonsRoot) menuButtonsRoot.classList.remove('hidden');
  });
}

const ROOM_CODE_LENGTH = 4;
const roomCodeCounter = document.getElementById('room-code-counter');

function normalizeRoomCode(raw) {
  return String(raw == null ? '' : raw).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, ROOM_CODE_LENGTH);
}

function applyRoomCodeFormatting() {
  if (!roomCodeInput) return;
  const before = roomCodeInput.value;
  const caretAtEnd = roomCodeInput.selectionStart === before.length;
  const legalBeforeCaret = normalizeRoomCode(before.slice(0, roomCodeInput.selectionStart ?? before.length)).length;
  const after = normalizeRoomCode(before);
  if (after !== before) {
    roomCodeInput.value = after;
    if (!caretAtEnd) {
      try { roomCodeInput.setSelectionRange(legalBeforeCaret, legalBeforeCaret); } catch (_) {}
    }
  }
  updateRoomCodeAffordances();
}

function updateRoomCodeAffordances() {
  if (!roomCodeInput) return;
  const len = roomCodeInput.value.length;
  const complete = len === ROOM_CODE_LENGTH;
  roomCodeInput.classList.toggle('code-complete', complete);
  roomCodeInput.classList.remove('code-error');
  if (roomCodeCounter) {
    roomCodeCounter.textContent = complete ? `${len} / ${ROOM_CODE_LENGTH} — press Join` : `${len} / ${ROOM_CODE_LENGTH}`;
    roomCodeCounter.classList.toggle('ready', complete);
  }
}

function flashRoomCodeError() {
  if (!roomCodeInput) return;
  roomCodeInput.classList.remove('code-complete', 'code-error');
  void roomCodeInput.offsetWidth;
  roomCodeInput.classList.add('code-error');
  roomCodeInput.focus();
  roomCodeInput.select();
}

if (roomCodeInput) {
  roomCodeInput.addEventListener('input', () => { applyRoomCodeFormatting(); hideJoinError(); });
  roomCodeInput.addEventListener('paste', (e) => {
    e.preventDefault();
    const pasted = (e.clipboardData || window.clipboardData).getData('text');
    roomCodeInput.value = normalizeRoomCode(pasted);
    hideJoinError();
    updateRoomCodeAffordances();
  });
  roomCodeInput.addEventListener('keydown', (e) => {
    if (!e.key) return; // Safety check
    if (e.key === 'Enter') {
      e.preventDefault();
      submitPrivateJoin();
    }
  });
  roomCodeInput.addEventListener('focus', () => { if (roomCodeInput.value.length) roomCodeInput.select(); });
  updateRoomCodeAffordances();
}

function submitPrivateJoin() {
  const code = normalizeRoomCode(roomCodeInput ? roomCodeInput.value : '');
  if (code.length !== ROOM_CODE_LENGTH) {
    showJoinError('Enter the 4-character room code from your friend\'s HUD (letters and numbers).');
    flashRoomCodeError();
    return;
  }
  joinGame({ matchType: 'private', zone: null, roomCode: code });
}

document.getElementById('btn-join-private').addEventListener('click', submitPrivateJoin);

if (settingsApplyBtn) {
  settingsApplyBtn.addEventListener('click', () => {
    if (!socket || !myIsHost) return;
    const zoneId = settingsZoneSelect ? settingsZoneSelect.value : 'oldCityCenter';
    const timeLimit = Number.parseInt(settingsTimeSelect ? settingsTimeSelect.value : '300', 10);
    const hunterSelect = document.getElementById('settingsHunterFogSelect');
    const propSelect = document.getElementById('settingsPropFogSelect');
    const hunterFogDistance = hunterSelect ? parseInt(hunterSelect.value, 10) || 550 : 550;
    const propFogDistance = propSelect ? parseInt(propSelect.value, 10) || 200 : 200;
    window.__activeHunterFog = hunterFogDistance;
    window.__activePropFog = propFogDistance;
    socket.emit('updateRoomSettings', { zoneId, timeLimit, hunterFogDistance, propFogDistance });
    if (typeof window.__updateRoleFog === 'function') {
      try { window.__updateRoleFog(myRole, amAlive, matchState); } catch (e) {}
    }
    if (matchState !== 'waiting') {
      restoreInGameFog();
    }
    closeHostSettings();
  });
}
if (settingsCloseBtn) {
  settingsCloseBtn.addEventListener('click', closeHostSettings);
}

function resetGuestDefaults() {
  isAuthPending = false;
  isRegistered = false;
  myUsername = null;
  const guestId = 'player_' + Math.random().toString(36).substring(2, 11);
  persistentPlayerId = guestId;
  try {
    sessionStorage.setItem('propHuntPlayerId', guestId);
    localStorage.removeItem('prophunt.playerId');
  } catch (e) {}

  const starter = guaranteedStarterSkinId();
  myEquippedSkin = starter;
  myLoadout = {
    equippedSkin: starter,
    primaryGun: DEFAULT_LOADOUT.primaryGun,
    secondaryGun: DEFAULT_LOADOUT.secondaryGun,
    primaryKnife: DEFAULT_LOADOUT.primaryKnife,
    secondaryKnife: DEFAULT_LOADOUT.secondaryKnife
  };
  myInventory = Array.from(new Set([...DEFAULT_INVENTORY, starter]));
  myCoins = 0;

  try {
    localStorage.removeItem(LS_EQUIPPED_SKIN);
    localStorage.setItem('prophunt.starterSkinId', starter);
  } catch (e) {}

  myDisplayName = 'Guest_' + String(guestId).slice(-4);
  updateAccountLabel();
  refreshStoreUi();
  refreshCharacterPreview();
  updateWeaponHud();

  if (typeof players !== 'undefined' && typeof myId !== 'undefined' && players[myId]) {
    players[myId].equippedSkin = starter;
    if (players[myId].loadout) players[myId].loadout.equippedSkin = starter;
    players[myId].inventory = myInventory.slice();
    updatePlayerMeshes();
  }
}

function normalizeMyLoadout(loadout, inventory) {
  if (!isRegistered) {
    const starter = guaranteedStarterSkinId();
    return {
      equippedSkin: starter,
      primaryGun: DEFAULT_LOADOUT.primaryGun,
      secondaryGun: DEFAULT_LOADOUT.secondaryGun,
      primaryKnife: DEFAULT_LOADOUT.primaryKnife,
      secondaryKnife: DEFAULT_LOADOUT.secondaryKnife
    };
  }
  const owned = new Set(Array.isArray(inventory) ? inventory : myInventory);
  const savedSkin = readSavedEquippedSkin();
  if (savedSkin) owned.add(savedSkin);
  if (myEquippedSkin) owned.add(myEquippedSkin);
  const source = (loadout && typeof loadout === 'object') ? loadout : {};
  const normalized = {};
  for (const slot of LOADOUT_SLOTS) {
    let wanted = typeof source[slot] === 'string' ? source[slot] : DEFAULT_LOADOUT[slot];
    if (slot === 'equippedSkin') {
      if (wanted === 'default' || !wanted) {
        wanted = defaultEquippedSkinId();
      } else if (wanted === MALE_STARTER_ID && (starterGender === 'female' || chosenStarterSkinId === FEMALE_STARTER_ID)) {
        wanted = FEMALE_STARTER_ID;
      }
      if (STORE_CATALOG[wanted] && (owned.has(wanted) || !STARTER_SKIN_IDS.includes(wanted))) {
        normalized[slot] = wanted;
      } else {
        normalized[slot] = savedSkin || defaultEquippedSkinId();
      }
    } else {
      normalized[slot] = (STORE_CATALOG[wanted] && owned.has(wanted)) ? wanted : DEFAULT_LOADOUT[slot];
    }
  }
  if (STARTER_SKIN_IDS.includes(normalized.equippedSkin)
      && normalized.equippedSkin !== chosenStarterSkinId
      && !(source && typeof source.equippedSkin === 'string' && STORE_CATALOG[source.equippedSkin])) {
    normalized.equippedSkin = guaranteedStarterSkinId();
  }
  return normalized;
}

function ensureExclusiveStarterInventory() {
  const keep = guaranteedStarterSkinId();
  myInventory = myInventory.filter((id) => !STARTER_SKIN_IDS.includes(id) || id === keep);
  if (!myInventory.includes(keep)) {
    myInventory.push(keep);
  }
}

function applyLoadoutState(inventory, loadout) {
  if (!isRegistered) {
    const starter = guaranteedStarterSkinId();
    myInventory = Array.from(new Set([...DEFAULT_INVENTORY, starter]));
    myLoadout = {
      equippedSkin: starter,
      primaryGun: DEFAULT_LOADOUT.primaryGun,
      secondaryGun: DEFAULT_LOADOUT.secondaryGun,
      primaryKnife: DEFAULT_LOADOUT.primaryKnife,
      secondaryKnife: DEFAULT_LOADOUT.secondaryKnife
    };
    myEquippedSkin = starter;
    return;
  }

  const savedSkin = readSavedEquippedSkin();
  if (Array.isArray(inventory)) {
    const set = new Set(inventory);
    for (const id of DEFAULT_INVENTORY) set.add(id);
    set.add(guaranteedStarterSkinId());
    if (savedSkin) set.add(savedSkin);
    if (myEquippedSkin) set.add(myEquippedSkin);
    myInventory = Array.from(set);
  }
  ensureExclusiveStarterInventory();
  if (savedSkin && !myInventory.includes(savedSkin)) {
    myInventory.push(savedSkin);
  }
  myLoadout = normalizeMyLoadout(loadout, myInventory);

  if (savedSkin && STORE_CATALOG[savedSkin]) {
    if (!myLoadout.equippedSkin || STARTER_SKIN_IDS.includes(myLoadout.equippedSkin) || !STORE_CATALOG[myLoadout.equippedSkin]) {
      myLoadout.equippedSkin = savedSkin;
    }
  }
  myEquippedSkin = myLoadout.equippedSkin;
  if (myEquippedSkin) {
    persistEquippedSkin(myEquippedSkin);
  }
}

function updateAllCoinCounters() {
  const coinStr = `${Number(myCoins || 0).toLocaleString()} Coins`;
  if (storeCoinBalance) {
    storeCoinBalance.textContent = coinStr;
  }
  document.querySelectorAll('#storeCoinBalance, .store-coin-balance, #menuCoins, #menuCoinBalance, #profileCoins, #inventoryCoins, [data-coin-balance]').forEach(el => {
    el.textContent = coinStr;
  });
  updateAccountLabel();
}

function updateAccountLabel() {
  if (menuAccountLabel) {
    let namePart;
    if (isRegistered) {
      namePart = 'Signed in as ' + (myUsername || myDisplayName);
      menuAccountLabel.textContent = `${namePart} · 🪙 ${Number(myCoins || 0).toLocaleString()} Coins`;
    } else if (isAuthPending) {
      namePart = 'Signing in as ' + (myUsername || myDisplayName);
      menuAccountLabel.textContent = `${namePart}…`;
    } else {
      namePart = 'Playing as ' + myDisplayName;
      menuAccountLabel.textContent = `${namePart} · 🪙 ${Number(myCoins || 0).toLocaleString()} Coins`;
    }
  }
  if (btnAuth) btnAuth.textContent = (isRegistered || isAuthPending) ? 'Account' : 'Register / Login';
  if (btnLogout) {
    if (isRegistered || isAuthPending) {
      btnLogout.classList.remove('hidden');
    } else {
      btnLogout.classList.add('hidden');
    }
  }
}

function applyWalletPayload(data) {
  if (!data) return;
  // Guard: If auto-login is pending or user is already registered, NEVER overwrite menu or state with guest payload
  if ((isAuthPending || isRegistered) && data.isRegistered === false) {
    return;
  }
  if (typeof data.coins === 'number') myCoins = data.coins;
  if (typeof data.isRegistered === 'boolean') {
    isRegistered = data.isRegistered;
    if (isRegistered) isAuthPending = false;
  }
  if (data.username !== undefined) myUsername = data.username || null;
  if (typeof data.genderLocked === 'boolean') {
    isGenderLocked = data.genderLocked;
    try { localStorage.setItem(LS_GENDER_LOCKED, data.genderLocked ? 'true' : 'false'); } catch (e) {}
  }
  if (data.gender === 'male' || data.gender === 'female') {
    starterGender = data.gender;
    hasChosenStarter = true;
    chosenStarterSkinId = data.gender === 'female' ? FEMALE_STARTER_ID : MALE_STARTER_ID;
    try {
      localStorage.setItem(LS_STARTER_GENDER, data.gender);
      const starterObj = STARTER_BY_GENDER[data.gender];
      if (starterObj) {
        localStorage.setItem(LS_STARTER_MODEL, starterObj.file);
        localStorage.setItem(LS_STARTER_SKIN, starterObj.id);
        if (data.gender === 'female' && (!myEquippedSkin || myEquippedSkin === MALE_STARTER_ID)) {
          localStorage.setItem(LS_EQUIPPED_SKIN, starterObj.id);
        }
      }
    } catch (e) {}
    ensureExclusiveStarterInventory();
  }
  if (data.equippedSkin) {
    const cleanSkin = cleanSkinId(data.equippedSkin) || data.equippedSkin;
    myEquippedSkin = cleanSkin;
    myLoadout.equippedSkin = cleanSkin;
    persistEquippedSkin(cleanSkin);
    if (cleanSkin === FEMALE_STARTER_ID) {
      starterGender = 'female';
      chosenStarterSkinId = FEMALE_STARTER_ID;
      hasChosenStarter = true;
    }
  }
  if (data.equippedLoadout) {
    myEquippedLoadout = cloneEquippedLoadout(data.equippedLoadout);
    try { localStorage.setItem(LS_EQUIPPED_LOADOUT, JSON.stringify(myEquippedLoadout)); } catch (e) {}
  } else if (data.loadout) {
    if (data.loadout.primaryGun) myEquippedLoadout.hunter.primary = data.loadout.primaryGun;
    if (data.loadout.secondaryGun) myEquippedLoadout.hunter.secondary = data.loadout.secondaryGun;
    if (data.loadout.primaryKnife) myEquippedLoadout.prop.primary = data.loadout.primaryKnife;
    if (data.loadout.secondaryKnife) myEquippedLoadout.prop.secondary = data.loadout.secondaryKnife;
  }
  myLoadout.primaryGun = myEquippedLoadout.hunter.primary;
  myLoadout.secondaryGun = myEquippedLoadout.hunter.secondary;
  myLoadout.primaryKnife = myEquippedLoadout.prop.primary;
  myLoadout.secondaryKnife = myEquippedLoadout.prop.secondary;

  if (data.loadout || data.inventory !== undefined || typeof data.equippedSkin === 'string') {
    applyLoadoutState(data.inventory, data.loadout || { equippedSkin: data.equippedSkin || myEquippedSkin });
  }
  if (Array.isArray(data.ownedSkins) && isRegistered) {
    for (const sId of data.ownedSkins) {
      const clean = cleanSkinId(sId) || sId;
      if (!myInventory.includes(clean)) myInventory.push(clean);
    }
  }
  if (Array.isArray(data.ownedWeapons) && isRegistered) {
    for (const wId of data.ownedWeapons) {
      if (!myInventory.includes(wId)) myInventory.push(wId);
    }
  }
  if (data.ok && data.itemId && isRegistered) {
    if (!myInventory.includes(data.itemId)) myInventory.push(data.itemId);
  }
  if (typeof data.displayName === 'string' && data.displayName) {
    myDisplayName = data.displayName;
  } else if (isRegistered && myUsername) {
    myDisplayName = myUsername;
  } else if (!isRegistered && !isAuthPending) {
    myDisplayName = 'Guest_' + String(persistentPlayerId).slice(-4);
  }
  updateAllCoinCounters();
  refreshStoreUi();
  updateWeaponHud();
}

function openAuthMenu() {
  if (!authOverlay) return;
  if (authError) {
    authError.textContent = '';
    authError.classList.add('hidden');
  }
  if (isRegistered) {
    if (authModalTitle) authModalTitle.textContent = 'ACCOUNT';
    if (authModalSubtitle) authModalSubtitle.textContent = `Signed in as ${myUsername || myDisplayName}`;
    if (authInputGroup) authInputGroup.classList.add('hidden');
    if (authActionBtns) authActionBtns.classList.add('hidden');
    if (authGuestBtn) authGuestBtn.classList.add('hidden');
    if (authModalLogoutBtn) authModalLogoutBtn.classList.remove('hidden');
  } else {
    if (authModalTitle) authModalTitle.textContent = 'ACCOUNT';
    if (authModalSubtitle) authModalSubtitle.textContent = 'Enter a unique username and password.';
    if (authInputGroup) authInputGroup.classList.remove('hidden');
    if (authActionBtns) authActionBtns.classList.remove('hidden');
    if (authGuestBtn) authGuestBtn.classList.remove('hidden');
    if (authModalLogoutBtn) authModalLogoutBtn.classList.add('hidden');
  }
  authOverlay.classList.remove('hidden');
}

function closeAuthMenu() {
  if (authOverlay) authOverlay.classList.add('hidden');
}

function showAuthError(message) {
  if (!authError) return;
  authError.textContent = message || 'Something went wrong.';
  authError.classList.remove('hidden');
}

function logoutUser() {
  const savedAuth = getSavedAuth();
  if (socket) {
    socket.emit('logoutAccount', savedAuth || {});
  }
  isAuthPending = false;
  clearAuth();
  try {
    localStorage.removeItem('prophunt.playerId');
    localStorage.removeItem(LS_EQUIPPED_SKIN);
  } catch (e) {}
  resetGuestDefaults();
  closeAuthMenu();
  openAuthMenu();
}

function isOwnedItem(itemId) {
  if (!itemId) return false;
  if (myInventory.includes(itemId)) return true;
  const item = STORE_CATALOG[itemId];
  if (item && item.type === 'skin') {
    const clean = cleanSkinId(itemId);
    return myInventory.some((invId) => cleanSkinId(invId) === clean);
  }
  // Free weapons are always owned
  const cleanId = cleanItemId(itemId) || itemId;
  if (FREE_WEAPON_IDS.includes(itemId) || FREE_WEAPON_IDS.includes(cleanId) ||
      cleanId === 'militiaCarbine' || cleanId === 'watchman9mm' || cleanId === 'fieldBlade' || cleanId === 'throwingKnife' || cleanId === 'Arrow') {
    return true;
  }
  // Weapons and store equipment
  const clean = (item && item.file ? item.file.replace(/\.glb$/i, '') : String(itemId).replace(/\.glb$/i, ''));
  if (myInventory.includes(clean)) return true;
  if (!clean.startsWith('l.') && myInventory.includes('l.' + clean)) return true;
  if (clean.startsWith('l.') && myInventory.includes(clean.slice(2))) return true;

  const normTarget = clean.toLowerCase().replace(/^l\./, '').replace(/[\s\-_.]/g, '');
  return myInventory.some((invId) => {
    if (!invId) return false;
    if (invId === itemId || invId === clean || invId === cleanId) return true;
    const invItem = STORE_CATALOG[invId];
    if (invItem && item && invItem.file && item.file && invItem.file.toLowerCase() === item.file.toLowerCase()) {
      return true;
    }
    const normInv = String(invId).toLowerCase().replace(/\.(glb|png)$/i, '').replace(/^l\./, '').replace(/[\s\-_.]/g, '');
    return normInv === normTarget;
  });
}

function isEquippedItem(itemId) {
  const clean = cleanItemId(itemId) || itemId;
  const item = STORE_CATALOG[clean] || STORE_CATALOG[itemId];
  if (!item) return false;
  if (item.type === 'skin') {
    const equipped = cleanSkinId(myLoadout.equippedSkin || myEquippedSkin);
    const target = cleanSkinId(itemId);
    return !!(equipped && target && equipped === target);
  }
  if (myEquippedLoadout) {
    if (isEquippedInSlot('hunter', 'primary', item.id) || isEquippedInSlot('hunter', 'secondary', item.id)) return true;
    if (isEquippedInSlot('prop', 'primary', item.id) || isEquippedInSlot('prop', 'secondary', item.id)) return true;
  }
  return !!(myLoadout[item.slot] === item.id);
}

function switchStoreTab(tab) {
  activeStoreTab = tab === 'inventory' ? 'inventory' : 'shop';
  hideCharacterHoverPreview();
  if (storeTabShop) storeTabShop.classList.toggle('active', activeStoreTab === 'shop');
  if (storeTabInventory) storeTabInventory.classList.toggle('active', activeStoreTab === 'inventory');
  if (storeTabContentShop) storeTabContentShop.classList.toggle('hidden', activeStoreTab !== 'shop');
  if (storeTabContentInventory) storeTabContentInventory.classList.toggle('hidden', activeStoreTab !== 'inventory');
  if (storeTabSubtitle) storeTabSubtitle.textContent = STORE_TAB_COPY[activeStoreTab] || STORE_TAB_COPY.shop;
  if (activeStoreTab === 'inventory') {
    refreshInventoryUi();
    refreshCharacterPreview();
  }
}

function refreshCharacterPreview() {
  const skinId = equippedItemId('equippedSkin') || myEquippedSkin || defaultEquippedSkinId();
  const skin = STORE_CATALOG[skinId];
  if (previewFigure) {
    previewFigure.classList.remove('skin-default', 'skin-shadow', 'skin-steel');
    const img = document.getElementById('previewFigureImg');
    if (img) {
      const src = itemPreviewSrc(skinId);
      if (src) {
        img.src = src;
        img.classList.remove('hidden');
        previewFigure.classList.remove('no-image');
      } else {
        img.classList.add('hidden');
        previewFigure.classList.add('no-image');
        previewFigure.textContent = 'Preview';
      }
    }
    previewFigure.dataset.skin = skinId;
    previewFigure.dataset.model = skinFileForId(skinId);
  }
  if (previewSkinName) {
    let name = skin ? skin.name : 'Standard Uniform';
    if (!skin && skinId === FEMALE_STARTER_ID) name = 'Casual Female';
    else if (!skin && skinId === MALE_STARTER_ID) name = 'Standard Uniform';
    previewSkinName.textContent = name;
  }
  if (previewLoadout) {
    previewLoadout.innerHTML = PREVIEW_LOADOUT_SLOTS.map(({ label, id }) => {
      return `<div class="preview-slot" data-slot="${id}"><span class="preview-slot-label">${label}</span><span class="preview-slot-value"><img class="preview-gear-thumb" alt="" /><span class="preview-gear-name"></span></span></div>`;
    }).join('');
    const values = previewLoadout.querySelectorAll('.preview-slot-value');
    PREVIEW_LOADOUT_SLOTS.forEach(({ id, role, subSlot, legacySlot }, index) => {
      let resolvedId = null;
      if (role && subSlot) {
        resolvedId = (myEquippedLoadout && myEquippedLoadout[role] && myEquippedLoadout[role][subSlot]) ||
          (myLoadout && myLoadout[legacySlot]) ||
          DEFAULT_EQUIPPED_LOADOUT[role][subSlot];
      } else {
        resolvedId = equippedItemId('equippedSkin') || myEquippedSkin || (myLoadout && myLoadout.equippedSkin) || defaultEquippedSkinId();
      }
      const item = STORE_CATALOG[resolvedId] || WEAPON_REGISTRY.find(w => w.id === resolvedId);
      const container = values[index];
      if (!container) return;
      const nameEl = container.querySelector('.preview-gear-name');
      const thumbEl = container.querySelector('.preview-gear-thumb');
      if (nameEl) {
        let displayName = item ? getItemDisplayName(item) : (resolvedId || '—');
        if (id === 'skin') {
          if (!item && resolvedId === FEMALE_STARTER_ID) displayName = 'Casual Female';
          else if (!item && resolvedId === MALE_STARTER_ID) displayName = 'Standard Uniform';
        }
        nameEl.textContent = displayName;
        nameEl.title = displayName;
      }
      if (thumbEl) {
        const src = item ? itemPreviewSrc(item) : (resolvedId ? itemPreviewSrc(resolvedId) : '');
        if (src) {
          thumbEl.src = src;
          thumbEl.alt = nameEl ? nameEl.textContent : '';
          thumbEl.classList.remove('hidden');
          thumbEl.onerror = () => {
            if (id === 'skin') thumbEl.src = '/images/skins/Casual_Character.png';
            else if (role === 'hunter') thumbEl.src = '/store/weapons/militiaCarbine.png';
            else thumbEl.src = '/store/weapons/fieldBlade.png';
          };
        } else {
          thumbEl.classList.add('hidden');
        }
      }
    });
  }
}

function setStoreStatus(message, color = '#8ee8ff') {
  if (!storeStatus) return;
  storeStatus.textContent = message || '';
  storeStatus.style.color = color;
}

function equipLoadoutWeapon(role, slot, weaponId) {
  if (!role || !slot || !weaponId) return;
  const cleanRole = String(role).toLowerCase().trim();
  const cleanSlot = String(slot).toLowerCase().trim();
  if (cleanRole !== 'hunter' && cleanRole !== 'prop') return;
  if (cleanSlot !== 'primary' && cleanSlot !== 'secondary') return;

  const clean = cleanItemId(weaponId) || weaponId;
  const item = STORE_CATALOG[clean] || STORE_CATALOG[weaponId] || WEAPON_REGISTRY.find(w => w.id === weaponId || w.id === clean);
  const targetWeaponId = (item && item.id) || clean;
  const itemName = item ? getItemDisplayName(item) : targetWeaponId;

  const isLeg = isLegendaryWeapon(item) || isLegendaryWeapon(targetWeaponId) || isLegendaryWeapon(clean) || isLegendaryWeapon(weaponId);
  if (isLeg && cleanRole === 'prop') {
    if (storeStatus) {
      storeStatus.textContent = 'Legendary weapons can only be equipped as Hunter weapons. Select a Hunter slot first.';
      storeStatus.style.color = '#ff8a7a';
    }
    return;
  }

  // Strict ownership check
  const isFree = (item && ((item.cost !== undefined ? item.cost : item.price) <= 0)) ||
    FREE_WEAPON_IDS.includes(targetWeaponId) ||
    FREE_WEAPON_IDS.includes(clean) ||
    targetWeaponId === 'standardRifle' || targetWeaponId === 'militiaCarbine' ||
    targetWeaponId === 'sidearmPistol' || targetWeaponId === 'watchman9mm' ||
    targetWeaponId === 'fieldBlade' || targetWeaponId === 'throwingKnife' ||
    targetWeaponId === 'Arrow';
  const owned = isOwnedItem(targetWeaponId) || isFree;
  if (!owned) {
    if (storeStatus) {
      storeStatus.textContent = 'You do not own this weapon.';
      storeStatus.style.color = '#ff8a7a';
    }
    return;
  }

  // Update local equipped loadout immediately
  if (!myEquippedLoadout) myEquippedLoadout = cloneEquippedLoadout(DEFAULT_EQUIPPED_LOADOUT);
  myEquippedLoadout[cleanRole][cleanSlot] = targetWeaponId;

  const legacySlot = cleanRole === 'hunter'
    ? (cleanSlot === 'secondary' ? 'secondaryGun' : 'primaryGun')
    : (cleanSlot === 'secondary' ? 'secondaryKnife' : 'primaryKnife');
  if (myLoadout) myLoadout[legacySlot] = targetWeaponId;

  try {
    localStorage.setItem(LS_EQUIPPED_LOADOUT, JSON.stringify(myEquippedLoadout));
  } catch (e) {}

  if (socket) {
    socket.emit('equipLoadoutWeapon', {
      role: cleanRole,
      slot: cleanSlot,
      weaponId: targetWeaponId,
      playerId: persistentPlayerId
    });
  }

  if (players && players[myId]) {
    if (!players[myId].equippedLoadout) players[myId].equippedLoadout = cloneEquippedLoadout(DEFAULT_EQUIPPED_LOADOUT);
    players[myId].equippedLoadout[cleanRole][cleanSlot] = targetWeaponId;
    if (players[myId].role === cleanRole) {
      if (!players[myId].roleWeapons) players[myId].roleWeapons = {};
      players[myId].roleWeapons[cleanSlot] = targetWeaponId;
      if (equippedWeapon === cleanSlot) {
        players[myId].activeWeaponId = targetWeaponId;
      }
    }
  }

  renderDedicatedLoadoutSlots();
  refreshInventoryUi();
  refreshCharacterPreview();
  updateWeaponHud();

  if (storeStatus) {
    const roleTitle = cleanRole === 'hunter' ? 'Hunter' : 'Prop';
    const slotTitle = cleanSlot === 'primary' ? 'Primary' : 'Secondary';
    storeStatus.textContent = `Equipped ${itemName} into ${roleTitle} — ${slotTitle}!`;
    storeStatus.style.color = '#8ee8ff';
  }

  if (hasJoined && amAlive && matchState === 'playing') {
    updateLocalFirstPersonWeaponModel();
    updateRemotePlayerWeaponModel(myId);
  }
}
window.equipLoadoutWeapon = equipLoadoutWeapon;

function requestEquipItem(itemId) {
  if (!socket) return;
  setStoreStatus('');
  const clean = cleanSkinId(itemId) || itemId;
  const item = STORE_CATALOG[clean] || STORE_CATALOG[itemId];
  if (!item) return;

  // Strict ownership gate: item can ONLY be equipped if already owned or a free default item
  const isFree = (item.cost !== undefined ? item.cost : item.price) <= 0 ||
    item.id === 'Casual_Character' || item.id === 'Casual_w' ||
    item.id === 'standardRifle' || item.id === 'sidearmPistol' ||
    item.id === 'fieldBlade' || item.id === 'throwingKnife';
  const owned = isOwnedItem(item.id) || isFree;
  if (!owned) {
    console.warn('[store] Cannot equip unowned item:', item.id);
    if (storeStatus) {
      storeStatus.textContent = 'You do not own this item.';
      storeStatus.style.color = '#ff8a7a';
    }
    return;
  }

  if (item.type === 'skin') {
    persistEquippedSkin(item.id);
    socket.emit('equipSkin', { skinId: item.id, playerId: persistentPlayerId });
    if (players[myId]) {
      players[myId].equippedSkin = item.id;
      players[myId].skinId = item.id;
      if (players[myId].loadout) players[myId].loadout.equippedSkin = item.id;
    }
    const myMesh = playerMeshes[myId];
    if (myMesh && !players[myId]?.isProp) {
      attachSkinToPlayer(myId, myMesh, item.id);
    }
    updatePlayerMeshes();
    refreshStoreUi();
    refreshCharacterPreview();
  } else {
    let targetRole = activeTargetLoadout.role;
    let targetSlot = activeTargetLoadout.slot;
    const isLeg = isLegendaryWeapon(item) || isLegendaryWeapon(item.id);
    if (isLeg) {
      if (targetRole === 'prop') {
        setStoreStatus('Legendary weapons can only be equipped as Hunter weapons. Select a Hunter slot first.', '#ff8a7a');
        if (preview3dStatus) {
          preview3dStatus.textContent = 'Legendary weapons can only be equipped as Hunter weapons. Select a Hunter slot first.';
          preview3dStatus.style.color = '#ff8a7a';
        }
        return false;
      }
      equipLoadoutWeapon('hunter', targetSlot, item.id);
      return true;
    }
    if (isPropWeapon(item) && targetRole !== 'prop') {
      targetRole = 'prop';
      activeTargetLoadout.role = 'prop';
    } else if (isHunterWeapon(item) && targetRole !== 'hunter') {
      targetRole = 'hunter';
      activeTargetLoadout.role = 'hunter';
    }
    equipLoadoutWeapon(targetRole, targetSlot, item.id);
    return true;
  }
}

function requestBuyItem(itemId) {
  if (!socket) return;
  const item = STORE_CATALOG[itemId];
  const targetId = (item && item.id) || itemId;
  const itemCost = (item && (item.cost !== undefined ? item.cost : item.price)) || 0;
  const buyPayload = {
    id: targetId,
    itemId: targetId,
    weaponId: targetId,
    skinId: targetId,
    category: (item && (item.slot || item.type)) || 'weapon',
    type: (item && item.type) || 'weapon',
    cost: itemCost,
    price: itemCost,
    playerId: persistentPlayerId
  };
  console.log('[buy-client] sending:', JSON.stringify(buyPayload));
  if (item && item.type === 'skin') socket.emit('buySkin', buyPayload);
  else socket.emit('buyItem', buyPayload);
}

function itemPreviewSrc(itemOrId) {
  const item = typeof itemOrId === 'string' ? STORE_CATALOG[itemOrId] : itemOrId;
  if (!item) return '';
  // Keep existing Store Player Skin card image paths completely unchanged
  if (item.type === 'skin') {
    return `/images/skins/${item.id}.png`;
  }
  // For Weapons cards, use matched thumb if available, or load thumbnail from /store/weapons/<filename>.png (matching each weapon's .glb base filename)
  if (item.thumb) return item.thumb;
  const filename = item.file ? item.file.replace(/\.glb$/i, '') : item.id;
  return `/store/weapons/${filename}.png`;
}

function createStoreSwatch(item) {
  const swatch = document.createElement('div');
  swatch.className = 'store-swatch ' + (STORE_SWATCH_CLASS[item.id] || '');
  swatch.classList.add('sw-image');
  const img = document.createElement('img');
  img.className = 'item-preview-img';
  img.src = itemPreviewSrc(item.id);
  img.alt = getItemDisplayName(item);
  img.loading = 'lazy';
  if (item.type !== 'skin') {
    img.onerror = () => {
      if (!img.dataset.failedOnce) {
        img.dataset.failedOnce = '1';
        const base = (item.file ? item.file.replace(/\.glb$/i, '') : item.id);
        img.src = `/store/weapons/${base}.png`;
      }
    };
  }
  swatch.appendChild(img);
  return swatch;
}

function createStoreCard(item, mode = 'shop') {
  const card = document.createElement('div');
  card.className = 'store-card';
  card.dataset.item = item.id;

  const isLeg = item.isLegendary || (typeof item.id === 'string' && item.id.startsWith('l.'));
  if (isLeg) {
    card.classList.add('legendary-card');
    const legBadge = document.createElement('span');
    legBadge.className = 'card-tier-badge badge-legendary';
    legBadge.textContent = 'LEGENDARY';
    card.appendChild(legBadge);

    const hunterOnlyBadge = document.createElement('span');
    hunterOnlyBadge.className = 'card-hunter-only-badge';
    hunterOnlyBadge.textContent = 'HUNTER ONLY';
    card.appendChild(hunterOnlyBadge);
  }

  card.appendChild(createStoreSwatch(item));

  const heading = document.createElement('h3');
  heading.textContent = getItemDisplayName(item);
  card.appendChild(heading);

  const desc = document.createElement('p');
  desc.className = 'store-desc';
  desc.textContent = item.stats || '';
  card.appendChild(desc);

  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.item = item.id;

  const owned = isOwnedItem(item.id);
  const equipped = isEquippedItem(item.id);

  if (mode === 'inventory') {
    const isSkin = item.type === 'skin';
    let isCurrentEquipped = false;
    if (isSkin) {
      isCurrentEquipped = isEquippedItem(item.id);
    } else {
      isCurrentEquipped = isEquippedInSlot(activeTargetLoadout.role, activeTargetLoadout.slot, item.id);
    }

    const badge = document.createElement('span');
    badge.className = 'equipped-badge' + (isCurrentEquipped ? ' visible' : ' hidden');
    badge.textContent = 'Equipped';
    card.appendChild(badge);
    button.className = 'store-action ' + (isCurrentEquipped ? 'equipped' : 'owned');
    button.disabled = false;
    button.textContent = isCurrentEquipped ? 'Equipped' : 'Equip';

    function handleInventoryCardEquip(e) {
      if (e) e.stopPropagation();
      if (isSkin) {
        if (!isCurrentEquipped && (owned || item.cost <= 0)) {
          requestEquipItem(item.id);
        } else {
          open3dPreviewModal(item);
        }
        return;
      }

      const isLegItem = isLegendaryWeapon(item) || (typeof item.id === 'string' && item.id.startsWith('l.'));
      if (isLegItem) {
        if (activeTargetLoadout.role === 'prop') {
          if (storeStatus) {
            storeStatus.textContent = 'Legendary weapons can only be equipped as Hunter weapons. Select a Hunter slot first.';
            storeStatus.style.color = '#ff8a7a';
          }
          return;
        }
        // Hunter role is selected: equip immediately into active Hunter slot!
        equipLoadoutWeapon('hunter', activeTargetLoadout.slot, item.id);
        return;
      }

      // Non-skin weapon: equip into active target slot via equipLoadoutWeapon!
      let targetRole = activeTargetLoadout.role;
      let targetSlot = activeTargetLoadout.slot;
      if (isPropWeapon(item) && targetRole !== 'prop') {
        targetRole = 'prop';
        activeTargetLoadout.role = 'prop';
      } else if (isHunterWeapon(item) && targetRole !== 'hunter') {
        targetRole = 'hunter';
        activeTargetLoadout.role = 'hunter';
      }
      equipLoadoutWeapon(targetRole, targetSlot, item.id);
    }

    const swatchEl = card.querySelector('.store-swatch');
    if (swatchEl) {
      swatchEl.style.cursor = 'pointer';
      swatchEl.title = 'Click to inspect in 360° 3D Preview';
      swatchEl.addEventListener('click', (ev) => {
        ev.stopPropagation();
        hideCharacterHoverPreview();
        open3dPreviewModal(item);
      });
    }

    button.addEventListener('click', handleInventoryCardEquip);
    card.addEventListener('click', (e) => {
      hideCharacterHoverPreview();
      handleInventoryCardEquip(e);
    });
  } else {
    // mode === 'shop'
    if (owned || item.cost <= 0) {
      button.id = `storeAction-${item.id}`;
      card.classList.add('is-owned');
      if (equipped) {
        card.classList.add('is-equipped');
        const eqBadge = document.createElement('span');
        eqBadge.className = 'equipped-badge visible';
        eqBadge.textContent = 'Equipped';
        card.appendChild(eqBadge);
      }
      button.className = 'store-action ' + (equipped ? 'equipped' : 'owned');
      button.disabled = false;
      button.textContent = equipped ? 'Equipped' : (item.cost <= 0 ? 'Included · Equip' : 'Equip');
      button.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!equipped) {
          requestEquipItem(item.id);
        } else {
          open3dPreviewModal(item);
        }
      });
    } else {
      // Unowned item: Clicking card OR button ALWAYS opens 360° Preview Popup
      button.id = `storePreviewBtn-${item.id}`;
      button.className = 'store-action store-buy-action';
      button.disabled = false;
      button.textContent = `Buy — ${item.cost}`;
      button.addEventListener('click', (e) => {
        e.stopPropagation();
        hideCharacterHoverPreview();
        open3dPreviewModal(item);
      });
    }
  }

  card.appendChild(button);

  // Clear badge/note right underneath the card stating that the player already owns it
  if (mode === 'shop' && (owned || item.cost <= 0)) {
    const ownedNote = document.createElement('div');
    ownedNote.className = 'store-owned-note';
    ownedNote.textContent = item.type === 'skin' ? '✓ You already own this skin' : '✓ You already own this weapon';
    card.appendChild(ownedNote);
  }

  if (mode !== 'inventory') {
    // Clicking anywhere on the card opens 360-degree interactive 3D preview
    card.addEventListener('click', () => {
      hideCharacterHoverPreview();
      open3dPreviewModal(item);
    });
  }

  return card;
}

function appendLegendarySection(container, items, mode = 'shop') {
  if (!container || items.length === 0) return;

  const section = document.createElement('section');
  section.className = 'store-section store-section-legendary';

  const title = document.createElement('div');
  title.className = 'store-section-title legendary-title';
  const label = document.createElement('span');
  label.textContent = '✦ LEGENDARY WEAPONS ✦';
  title.appendChild(label);

  const sub = document.createElement('span');
  sub.className = 'legendary-subtitle';
  sub.textContent = 'ELITE ARSENAL · GOLD STATUS';
  title.appendChild(sub);
  section.appendChild(title);

  const grid = document.createElement('div');
  grid.className = 'store-grid';
  for (const item of items) grid.appendChild(createStoreCard(item, mode));
  section.appendChild(grid);
  container.appendChild(section);
}

function appendCategorySection(container, category, items, mode = 'inventory') {
  if (!container || items.length === 0) return;

  const section = document.createElement('section');
  section.className = 'store-section';

  const title = document.createElement('div');
  title.className = 'store-section-title';
  const label = document.createElement('span');
  label.textContent = category.label;
  title.appendChild(label);

  const equippedItem = STORE_CATALOG[equippedItemId(category.slot)];
  const current = document.createElement('span');
  current.className = 'store-slot-current';
  current.textContent = equippedItem ? `Equipped: ${getItemDisplayName(equippedItem)}` : '';
  title.appendChild(current);
  section.appendChild(title);

  const grid = document.createElement('div');
  grid.className = 'store-grid';
  for (const item of items) grid.appendChild(createStoreCard(item, mode));
  section.appendChild(grid);
  container.appendChild(section);
}

function itemsForCategory(type) {
  if (type === 'skin') {
    return SHOP_SKIN_ORDER.map((id) => STORE_CATALOG[id]).filter(Boolean);
  }
  if (type === 'hunterWeapon') {
    return STORE_ITEM_IDS.map((id) => STORE_CATALOG[id])
      .filter((item) => item && !item.legacy && !isLegendaryWeapon(item) && isHunterWeapon(item));
  }
  if (type === 'propWeapon') {
    return STORE_ITEM_IDS.map((id) => STORE_CATALOG[id])
      .filter((item) => item && !item.legacy && !isLegendaryWeapon(item) && isPropWeapon(item));
  }
  return STORE_ITEM_IDS.map((id) => STORE_CATALOG[id]).filter((item) => item && item.type === type && !item.legacy && !isLegendaryWeapon(item));
}

function renderShopCatalog() {
  if (!shopItemsEl) return;
  shopItemsEl.innerHTML = '';

  // Exact Store Display Order:
  // 1. Player Skins (first)
  const skinCategory = STORE_CATEGORIES.find((c) => c.type === 'skin') || { type: 'skin', slot: 'equippedSkin', label: 'Player Skins' };
  const skinItems = itemsForCategory('skin');
  appendCategorySection(shopItemsEl, skinCategory, skinItems, 'shop');

  // 2. Hunter Weapons (second)
  const hunterCategory = STORE_CATEGORIES.find((c) => c.type === 'hunterWeapon') || { type: 'hunterWeapon', label: 'Hunter Weapons' };
  const hunterItems = itemsForCategory('hunterWeapon');
  appendCategorySection(shopItemsEl, hunterCategory, hunterItems, 'shop');

  // 3. Prop Weapons (third)
  const propCategory = STORE_CATEGORIES.find((c) => c.type === 'propWeapon') || { type: 'propWeapon', label: 'Prop Weapons' };
  const propItems = itemsForCategory('propWeapon');
  appendCategorySection(shopItemsEl, propCategory, propItems, 'shop');

  // 4. Legendary Weapons (last — all l. prefixed weapons in gold-styled section)
  const legendaryItems = STORE_ITEM_IDS.map((id) => STORE_CATALOG[id])
    .filter((item) => item && isLegendaryWeapon(item));
  if (legendaryItems.length > 0) {
    appendLegendarySection(shopItemsEl, legendaryItems, 'shop');
  }

  if (!shopItemsEl.children.length) {
    const empty = document.createElement('p');
    empty.className = 'store-empty';
    empty.textContent = 'Store catalog currently unavailable.';
    shopItemsEl.appendChild(empty);
  }
}

function renderDedicatedLoadoutSlots() {
  if (!inventoryLoadoutSlotsEl) return;
  inventoryLoadoutSlotsEl.innerHTML = '';

  const header = document.createElement('div');
  header.className = 'inventory-loadout-header';

  const heading = document.createElement('div');
  heading.className = 'inventory-loadout-heading';
  heading.innerHTML = '<span>Equipped Loadout</span><small>Select a slot card below, then click an owned weapon to equip</small>';
  header.appendChild(heading);

  const activeRoleLabel = activeTargetLoadout.role === 'hunter' ? 'Hunter' : 'Prop';
  const activeSlotLabel = activeTargetLoadout.slot === 'primary' ? 'Primary' : 'Secondary';

  const targetBanner = document.createElement('div');
  targetBanner.id = 'loadoutTargetBanner';
  targetBanner.className = 'loadout-target-banner';
  targetBanner.innerHTML = `
    <span class="target-pulse-dot"></span>
    <span class="target-banner-text">Target Slot: <strong id="loadoutTargetSlotLabel">${activeRoleLabel} — ${activeSlotLabel} Weapon</strong></span>
    <span class="target-banner-hint">(Select a weapon below to equip into ${activeRoleLabel} - ${activeSlotLabel})</span>
  `;
  header.appendChild(targetBanner);
  inventoryLoadoutSlotsEl.appendChild(header);

  const rolesContainer = document.createElement('div');
  rolesContainer.className = 'loadout-roles-container';

  const sectionsConfig = [
    {
      role: 'hunter',
      title: 'Hunter Weapons',
      slots: [
        { slot: 'primary', keyLabel: 'KEY 1', label: 'Primary Weapon' },
        { slot: 'secondary', keyLabel: 'KEY 2', label: 'Secondary Weapon' }
      ]
    },
    {
      role: 'prop',
      title: 'Prop Weapons',
      slots: [
        { slot: 'primary', keyLabel: 'KEY 1', label: 'Primary Weapon' },
        { slot: 'secondary', keyLabel: 'KEY 2', label: 'Secondary Weapon' }
      ]
    }
  ];

  for (const sec of sectionsConfig) {
    const roleSection = document.createElement('div');
    roleSection.className = `loadout-role-section loadout-role-${sec.role}`;

    const titleEl = document.createElement('div');
    titleEl.className = 'loadout-role-title';
    titleEl.innerHTML = `<span class="role-name">${sec.title}</span>`;
    roleSection.appendChild(titleEl);

    const cardsGrid = document.createElement('div');
    cardsGrid.className = 'loadout-mini-cards-grid';

    for (const slotInfo of sec.slots) {
      const isTarget = activeTargetLoadout.role === sec.role && activeTargetLoadout.slot === slotInfo.slot;
      const equippedWeaponId = (myEquippedLoadout && myEquippedLoadout[sec.role] && myEquippedLoadout[sec.role][slotInfo.slot]) || DEFAULT_EQUIPPED_LOADOUT[sec.role][slotInfo.slot];
      const item = STORE_CATALOG[equippedWeaponId] || WEAPON_REGISTRY.find(w => w.id === equippedWeaponId);
      const weaponName = item ? getItemDisplayName(item) : (equippedWeaponId || '—');
      const thumbSrc = itemPreviewSrc(equippedWeaponId);

      const card = document.createElement('div');
      card.className = 'loadout-mini-slot-card' + (isTarget ? ' is-active-target' : '');
      card.dataset.role = sec.role;
      card.dataset.slot = slotInfo.slot;
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');

      card.innerHTML = `
        <div class="slot-card-top">
          <span class="slot-card-key">${slotInfo.keyLabel}</span>
          <span class="slot-card-type">${slotInfo.label}</span>
        </div>
        <div class="slot-card-body">
          <div class="slot-card-thumb-wrap">
            <img class="slot-card-thumb" src="${thumbSrc}" alt="${weaponName}" onerror="this.onerror=null;this.src='/store/weapons/militiaCarbine.png';" />
          </div>
          <div class="slot-card-info">
            <div class="slot-card-weapon-name" title="${weaponName}">${weaponName}</div>
            <div class="slot-card-status">${isTarget ? '★ Active Target' : 'Click to Select'}</div>
          </div>
        </div>
      `;

      card.addEventListener('click', () => {
        activeTargetLoadout = { role: sec.role, slot: slotInfo.slot };
        renderDedicatedLoadoutSlots();
        refreshInventoryUi();
        if (storeStatus) {
          storeStatus.textContent = `Target slot: ${sec.title} — ${slotInfo.label}. Select a weapon below to equip.`;
          storeStatus.style.color = '#8ee8ff';
        }
      });

      cardsGrid.appendChild(card);
    }

    roleSection.appendChild(cardsGrid);
    rolesContainer.appendChild(roleSection);
  }

  inventoryLoadoutSlotsEl.appendChild(rolesContainer);
}

function refreshInventoryUi() {
  renderDedicatedLoadoutSlots();
  if (!inventoryItemsEl) return;
  inventoryItemsEl.innerHTML = '';

  // 1. Owned Player Skins (first)
  const skinCategory = STORE_CATEGORIES.find((c) => c.type === 'skin') || { type: 'skin', slot: 'equippedSkin', label: 'Player Skins' };
  const ownedSkins = STARTER_SKIN_IDS.map((id) => STORE_CATALOG[id]).concat(itemsForCategory('skin')).filter((item) => item && isOwnedItem(item.id));
  appendCategorySection(inventoryItemsEl, skinCategory, ownedSkins, 'inventory');

  // 2. Owned Hunter Weapons (second)
  const hunterCategory = STORE_CATEGORIES.find((c) => c.type === 'hunterWeapon') || { type: 'hunterWeapon', label: 'Hunter Weapons' };
  const ownedHunter = itemsForCategory('hunterWeapon').filter((item) => item && isOwnedItem(item.id));
  appendCategorySection(inventoryItemsEl, hunterCategory, ownedHunter, 'inventory');

  // 3. Owned Prop Weapons (third)
  const propCategory = STORE_CATEGORIES.find((c) => c.type === 'propWeapon') || { type: 'propWeapon', label: 'Prop Weapons' };
  const ownedProp = itemsForCategory('propWeapon').filter((item) => item && isOwnedItem(item.id));
  appendCategorySection(inventoryItemsEl, propCategory, ownedProp, 'inventory');

  // 4. Owned Legendary Weapons (last — gold-styled section)
  const ownedLegendary = STORE_ITEM_IDS.map((id) => STORE_CATALOG[id])
    .filter((item) => item && isLegendaryWeapon(item) && isOwnedItem(item.id));
  if (ownedLegendary.length > 0) {
    appendLegendarySection(inventoryItemsEl, ownedLegendary, 'inventory');
  }
}

function refreshStoreUi() {
  if (storeCoinBalance) storeCoinBalance.textContent = `${myCoins} Coins`;
  renderShopCatalog();
  refreshInventoryUi();
  refreshCharacterPreview();
  reanchorCharacterHoverPreview();
  if (preview3dActive && active3dPreviewItem) {
    updatePreviewActionButton();
  }
}

function renderStore() {
  refreshStoreUi();
}
function renderInventory() {
  refreshInventoryUi();
}
window.renderStore = renderStore;
window.renderInventory = renderInventory;

function close3dPreviewModal() {
  preview3dActive = false;
  if (preview3dAnimId) {
    cancelAnimationFrame(preview3dAnimId);
    preview3dAnimId = null;
  }
  closeBuyConfirmModal();
  if (storePreviewModal) storePreviewModal.classList.add('hidden');

  if (preview3dScene) {
    preview3dScene.traverse((obj) => {
      if (obj.geometry) {
        try { obj.geometry.dispose(); } catch (e) {}
      }
      if (obj.material) {
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => {
            if (m.map) { try { m.map.dispose(); } catch (e) {} }
            try { m.dispose(); } catch (e) {}
          });
        } else {
          if (obj.material.map) { try { obj.material.map.dispose(); } catch (e) {} }
          try { obj.material.dispose(); } catch (e) {}
        }
      }
    });
    while (preview3dScene.children.length > 0) {
      preview3dScene.remove(preview3dScene.children[0]);
    }
  }

  if (preview3dRenderer) {
    try { preview3dRenderer.dispose(); } catch (e) {}
    if (preview3dRenderer.domElement && preview3dRenderer.domElement.parentNode) {
      preview3dRenderer.domElement.parentNode.removeChild(preview3dRenderer.domElement);
    }
    preview3dRenderer = null;
  }

  preview3dPivot = null;
  preview3dScene = null;
  preview3dCamera = null;
  active3dPreviewItem = null;
}
window.__close3dPreviewModal = close3dPreviewModal;

function closeBuyConfirmModal() {
  if (storeBuyConfirmModal) storeBuyConfirmModal.classList.add('hidden');
}
window.__closeBuyConfirmModal = closeBuyConfirmModal;

function openBuyConfirmModal(item) {
  if (!storeBuyConfirmModal || !item) return;
  const dName = getItemDisplayName(item);
  if (confirmBuyPrompt) confirmBuyPrompt.textContent = `Buy ${dName} for ${item.cost} coins?`;
  if (confirmItemName) confirmItemName.textContent = dName;
  if (confirmItemPrice) confirmItemPrice.textContent = `${item.cost} Coins`;
  storeBuyConfirmModal.classList.remove('hidden');
}

function updatePreviewActionButton() {
  if (!preview3dActionBtn || !active3dPreviewItem) return;
  const item = active3dPreviewItem;
  const equipped = isEquippedItem(item.id);
  const owned = isOwnedItem(item.id);

  if (equipped) {
    preview3dActionBtn.textContent = 'Equipped';
    preview3dActionBtn.disabled = true;
    preview3dActionBtn.className = 'preview-3d-action-btn equipped';
  } else if (owned) {
    preview3dActionBtn.textContent = 'Equip';
    preview3dActionBtn.disabled = false;
    preview3dActionBtn.className = 'preview-3d-action-btn owned';
  } else if (item.cost <= 0) {
    preview3dActionBtn.textContent = 'Included · Equip';
    preview3dActionBtn.disabled = false;
    preview3dActionBtn.className = 'preview-3d-action-btn owned';
  } else {
    preview3dActionBtn.textContent = `Buy — ${item.cost}`;
    preview3dActionBtn.disabled = false;
    preview3dActionBtn.className = 'preview-3d-action-btn';
  }
}

function open3dPreviewModal(item) {
  if (!item || !storePreviewModal) return;
  close3dPreviewModal();

  active3dPreviewItem = item;
  preview3dActive = true;
  hideCharacterHoverPreview();

  const isLeg = item.isLegendary || (typeof item.id === 'string' && item.id.startsWith('l.'));
  if (preview3dBox) preview3dBox.classList.toggle('preview-legendary', isLeg);
  if (preview3dTitle) preview3dTitle.textContent = getItemDisplayName(item);

  if (preview3dBadge) {
    if (isLeg) {
      preview3dBadge.textContent = 'LEGENDARY · HUNTER ONLY';
      preview3dBadge.className = 'preview-3d-badge badge-legendary';
    } else if (item.type === 'skin') {
      preview3dBadge.textContent = 'PLAYER SKIN';
      preview3dBadge.className = 'preview-3d-badge badge-standard';
    } else {
      const slotLabel = item.slot === 'primaryGun' ? 'PRIMARY WEAPON'
        : item.slot === 'secondaryGun' ? 'SECONDARY WEAPON'
        : item.slot === 'primaryKnife' ? 'PRIMARY MELEE'
        : item.slot === 'secondaryKnife' ? 'SECONDARY THROWN'
        : 'WEAPON';
      preview3dBadge.textContent = slotLabel;
      preview3dBadge.className = 'preview-3d-badge badge-standard';
    }
  }

  if (preview3dCost) {
    preview3dCost.textContent = item.cost <= 0 ? 'FREE' : `🪙 ${item.cost.toLocaleString()} Coins`;
  }
  if (preview3dStatus) {
    preview3dStatus.textContent = '';
  }
  updatePreviewActionButton();

  storePreviewModal.classList.remove('hidden');
  if (preview3dLoading) {
    preview3dLoading.classList.remove('hidden');
    preview3dLoading.innerHTML = '<div class="preview-spinner"></div><span>Loading 3D Model...</span>';
  }

  const container = preview3dCanvasContainer;
  if (!container) return;
  container.innerHTML = '';

  const rect = container.getBoundingClientRect();
  const width = rect.width || 640;
  const height = rect.height || 380;

  preview3dScene = new THREE.Scene();
  preview3dCamera = new THREE.PerspectiveCamera(45, width / height, 0.05, 1000);

  preview3dRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  preview3dRenderer.setSize(width, height);
  preview3dRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  if (THREE.SRGBColorSpace) preview3dRenderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(preview3dRenderer.domElement);

  // Bright AmbientLight + HemisphereLight + DirectionalLight so models are never pitch black or clipped
  const ambient = new THREE.AmbientLight(0xffffff, 1.4);
  preview3dScene.add(ambient);
  const hemiLight = new THREE.HemisphereLight(0xffffff, 0x555566, 1.2);
  hemiLight.position.set(0, 50, 0);
  preview3dScene.add(hemiLight);
  const keyLight = new THREE.DirectionalLight(0xfff5e6, 1.8);
  keyLight.position.set(6, 12, 10);
  preview3dScene.add(keyLight);
  const fillLight = new THREE.DirectionalLight(0x88bbff, 1.1);
  fillLight.position.set(-6, -6, -8);
  preview3dScene.add(fillLight);
  const rimLight = new THREE.DirectionalLight(0xffffff, 1.0);
  rimLight.position.set(0, 10, -6);
  preview3dScene.add(rimLight);

  preview3dPivot = new THREE.Group();
  preview3dScene.add(preview3dPivot);

  let modelUrl = '';
  if (item.type === 'skin') {
    // Player Skins MUST load from /Skins/Players/<exactFilename>.glb using skinFileForId
    const skinFileName = skinFileForId(item.id) || (item.file ? (item.file.endsWith('.glb') ? item.file : item.file + '.glb') : (item.id + '.glb'));
    modelUrl = `/Skins/Players/${skinFileName}`;
  } else {
    // Weapons MUST load from /Skins/Weapons/<exactFilename>.glb (matching exact filename scanned by server.js, including l. legendary weapons)
    let weaponFileName = item.file || (item.id + '.glb');
    if (!weaponFileName.toLowerCase().endsWith('.glb')) weaponFileName += '.glb';
    modelUrl = `/Skins/Weapons/${weaponFileName}`;
  }

  previewGltfLoader.load(
    modelUrl,
    (gltf) => {
      if (!preview3dActive || active3dPreviewItem !== item) return;
      if (preview3dLoading) preview3dLoading.classList.add('hidden');

      const model = gltf.scene;

      // Critical for rigged SkinnedMesh player skins so Three.js does not cull them out of the preview box
      model.traverse((child) => {
        child.visible = true;
        child.frustumCulled = false;
        if (child.isMesh || child.isSkinnedMesh) {
          if (child.material) {
            const mats = Array.isArray(child.material) ? child.material : [child.material];
            mats.forEach((mat) => {
              mat.side = THREE.DoubleSide;
              mat.needsUpdate = true;
            });
          }
        }
      });

      // Call model.updateMatrixWorld(true), compute box, get size and center
      model.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(model);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);

      // Center model at (0, 0, 0) and scale uniformly so largest dimension fits cleanly inside preview camera view
      const maxDim = Math.max(size.x, size.y, size.z) || 1;
      const targetDim = 2.1;
      const scale = maxDim > 0.0001 ? targetDim / maxDim : 1;
      model.scale.setScalar(scale);

      model.position.set(-center.x * scale, -center.y * scale, -center.z * scale);
      model.updateMatrixWorld(true);

      preview3dPivot.add(model);

      // Point preview camera at (0, 0, 0) with safe near = 0.05 and far = 1000
      preview3dCamera.near = 0.05;
      preview3dCamera.far = 1000;
      preview3dCamera.position.set(0, 0, 3.2);
      preview3dCamera.lookAt(0, 0, 0);
      preview3dCamera.updateProjectionMatrix();
    },
    undefined,
    (err) => {
      console.warn('[store-360] failed to load:', modelUrl, err);
      if (preview3dLoading) {
        preview3dLoading.innerHTML = '<span style="color: #ff8a7a;">3D Model Preview Unavailable</span>';
      }
    }
  );

  function renderPreview() {
    if (!preview3dActive) return;
    preview3dAnimId = requestAnimationFrame(renderPreview);

    if (preview3dPivot && !isPreview3dDragging) {
      preview3dPivot.rotation.y += 0.012; // Continuous smooth 360-degree rotation
    }

    if (preview3dRenderer && preview3dScene && preview3dCamera) {
      preview3dRenderer.render(preview3dScene, preview3dCamera);
    }
  }
  renderPreview();
}

function openStore() {
  switchStoreTab('shop');
  if (storeOverlay) storeOverlay.classList.remove('hidden');
  if (storeStatus) { storeStatus.textContent = ''; storeStatus.style.color = '#8ee8ff'; }
  refreshStoreUi();
}

function closeStore() {
  close3dPreviewModal();
  hideCharacterHoverPreview();
  if (storeOverlay) storeOverlay.classList.add('hidden');
}

function handleStoreAction(itemId) {
  if (!socket) return;
  if (storeStatus) storeStatus.textContent = '';
  const item = STORE_CATALOG[itemId];
  if (item) {
    open3dPreviewModal(item);
  }
}

let hoverPreviewCard = null;   
let hoverPreviewFrame = 0;     

function populateCharacterHoverPreview(item) {
  if (!characterHoverPreview || !item) return;
  const rarity = storeItemRarity(item);
  const src = itemPreviewSrc(item.id);
  const displayName = getItemDisplayName(item);

  if (chpImage) {
    if (src) {
      chpImage.src = src; chpImage.alt = displayName + ' — full preview'; chpImage.classList.remove('hidden');
      if (chpFallback) chpFallback.classList.add('hidden');
    } else {
      chpImage.removeAttribute('src'); chpImage.classList.add('hidden');
      if (chpFallback) { chpFallback.textContent = STORE_ITEM_ICON[item.id] || '🎭'; chpFallback.classList.remove('hidden'); }
    }
  }
  if (chpTitle) { chpTitle.textContent = displayName; chpTitle.title = displayName; }
  if (chpRarity) chpRarity.textContent = rarity.label;
  if (chpTheme) chpTheme.textContent = item.stats ? rarity.theme + ' ' + item.stats : rarity.theme;
  characterHoverPreview.setAttribute('data-rarity', rarity.key);

  if (chpCost) {
    chpCost.classList.remove('state-owned', 'state-equipped');
    let label;
    if (isEquippedItem(item.id)) { chpCost.classList.add('state-equipped'); label = 'Equipped — active loadout'; }
    else if (isOwnedItem(item.id)) { chpCost.classList.add('state-owned'); label = 'Owned — equip from Inventory'; }
    else if (item.cost <= 0) { label = 'FREE — starter reward'; }
    else if (myCoins < item.cost) { label = item.cost + ' coins — need ' + (item.cost - myCoins) + ' more'; }
    else { label = item.cost + ' coins'; }
    chpCost.textContent = '';
    const coin = document.createElement('span'); coin.className = 'chp-coins'; coin.textContent = '🪙';
    const price = document.createElement('span'); price.textContent = label;
    chpCost.appendChild(coin); chpCost.appendChild(price);
  }
}

function positionCharacterHoverPreview() {
  if (!characterHoverPreview || !hoverPreviewCard || !hoverPreviewCard.isConnected) { hideCharacterHoverPreview(); return; }
  const GAP = 12;
  const popupW = characterHoverPreview.offsetWidth;
  const popupH = characterHoverPreview.offsetHeight;
  const rect = hoverPreviewCard.getBoundingClientRect();

  let bounds = { left: GAP, top: GAP, right: window.innerWidth - GAP, bottom: window.innerHeight - GAP };
  if (storePanelEl && storeOverlay && !storeOverlay.classList.contains('hidden')) {
    const panel = storePanelEl.getBoundingClientRect();
    bounds.left = Math.max(bounds.left, panel.left + 10); bounds.top = Math.max(bounds.top, panel.top + 10);
    bounds.right = Math.min(bounds.right, panel.right - 10); bounds.bottom = Math.min(bounds.bottom, panel.bottom - 10);
  }
  const fits = (x, y) => x >= bounds.left && y >= bounds.top && x + popupW <= bounds.right && y + popupH <= bounds.bottom;
  const cardCenterX = rect.left + rect.width / 2;
  const candidates = [
    { x: cardCenterX - popupW / 2, y: rect.top - popupH - GAP },
    { x: rect.right + GAP, y: rect.top - 24 },
    { x: rect.left - popupW - GAP, y: rect.top - 24 },
    { x: cardCenterX - popupW / 2, y: rect.bottom + GAP }
  ];
  let best = null;
  for (const candidate of candidates) { if (fits(candidate.x, candidate.y)) { best = candidate; break; } }
  if (!best) best = candidates[0];

  const maxX = Math.max(bounds.left, bounds.right - popupW);
  const maxY = Math.max(bounds.top, bounds.bottom - popupH);
  const x = Math.min(Math.max(best.x, bounds.left), maxX);
  const y = Math.min(Math.max(best.y, bounds.top), maxY);
  characterHoverPreview.style.left = Math.round(x) + 'px';
  characterHoverPreview.style.top = Math.round(y) + 'px';
}

function showCharacterHoverPreview(card) {
  if (preview3dActive) return;
  if (!characterHoverPreview || !card) return;
  const item = STORE_CATALOG[card.dataset.item];
  if (!item) return;
  hoverPreviewCard = card;
  populateCharacterHoverPreview(item);
  positionCharacterHoverPreview();
  characterHoverPreview.classList.add('visible');
  characterHoverPreview.setAttribute('aria-hidden', 'false');
}

function hideCharacterHoverPreview() {
  hoverPreviewCard = null;
  if (!characterHoverPreview) return;
  characterHoverPreview.classList.remove('visible');
  characterHoverPreview.setAttribute('aria-hidden', 'true');
}

function scheduleCharacterHoverReposition() {
  if (!hoverPreviewCard || hoverPreviewFrame) return;
  hoverPreviewFrame = window.requestAnimationFrame(() => {
    hoverPreviewFrame = 0;
    positionCharacterHoverPreview();
  });
}

function reanchorCharacterHoverPreview() {
  const card = hoverPreviewCard;
  if (!card) return;
  const itemId = card.dataset.item;
  hideCharacterHoverPreview();
  const container = activeStoreTab === 'inventory' ? inventoryItemsEl : shopItemsEl;
  let next = null;
  if (container && itemId) {
    const safeId = (window.CSS && CSS.escape) ? CSS.escape(itemId) : itemId.replace(/[^a-zA-Z0-9_-]/g, '');
    next = container.querySelector('.store-card[data-item="' + safeId + '"]');
  }
  if (next && next !== card && next.isConnected) showCharacterHoverPreview(next);
}

function bindCharacterHoverPreview() {
  if (!characterHoverPreview) return;
  const containers = [shopItemsEl, inventoryItemsEl].filter(Boolean);
  for (const container of containers) {
    container.addEventListener('mouseover', (event) => {
      const card = event.target instanceof Element ? event.target.closest('.store-card') : null;
      if (!card || !container.contains(card)) return;
      if (card === hoverPreviewCard) return; 
      showCharacterHoverPreview(card);
    });
    container.addEventListener('mousemove', scheduleCharacterHoverReposition);
    container.addEventListener('mouseout', (event) => {
      if (!hoverPreviewCard) return;
      const card = event.target instanceof Element ? event.target.closest('.store-card') : null;
      if (card && card !== hoverPreviewCard) return; 
      const next = event.relatedTarget;
      if (next instanceof Element && hoverPreviewCard.contains(next)) return;
      hideCharacterHoverPreview();
    });
  }
  for (const scroller of [storeTabContentShop, storeTabContentInventory]) {
    if (scroller) scroller.addEventListener('scroll', scheduleCharacterHoverReposition, { passive: true });
  }
  window.addEventListener('resize', scheduleCharacterHoverReposition);
  window.addEventListener('blur', hideCharacterHoverPreview);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hideCharacterHoverPreview();
  });
}

function persistStarterChoice(gender) {
  const starter = STARTER_BY_GENDER[gender];
  if (!starter) return false;
  starterGender = gender;
  chosenStarterSkinId = starter.id;
  hasChosenStarter = true;
  isGenderLocked = true;
  try {
    localStorage.setItem(LS_STARTER_GENDER, gender);
    localStorage.setItem(LS_STARTER_MODEL, starter.file);
    localStorage.setItem(LS_STARTER_SKIN, starter.id);
    localStorage.setItem(LS_GENDER_LOCKED, 'true');
  } catch (err) {}
  return true;
}

function selectedStarterGender() {
  const checked = starterRadios.find((radio) => radio.checked);
  return checked ? checked.value : null;
}

function reflectStarterSelection() {
  if (isGenderLocked) return;
  const gender = selectedStarterGender();
  const starter = gender ? STARTER_BY_GENDER[gender] : null;
  if (starterConfirmBtn) starterConfirmBtn.disabled = !starter;
  if (starterStatus) {
    starterStatus.textContent = starter ? `Starter selected: ${starter.label}` : 'Tap a card above to preview your starter.';
  }
}

function openStarterSelection() {
  if (!starterOverlay) return;
  const isLocked = isGenderLocked || hasChosenStarter || !!starterGender;
  const target = starterGender || 'male';

  const starterKicker = document.getElementById('starterKicker');
  const starterTitle = document.getElementById('starterTitle');
  const starterSub = document.getElementById('starterSub');
  const genderCardsContainer = document.getElementById('genderCardsContainer');
  const genderCardMale = document.getElementById('genderCardMale');
  const genderCardFemale = document.getElementById('genderCardFemale');
  const genderSelectCopyMale = document.getElementById('genderSelectCopyMale');
  const genderSelectCopyFemale = document.getElementById('genderSelectCopyFemale');
  const starterCloseBtn = document.getElementById('starterCloseBtn');

  if (isLocked && starterGender) {
    if (starterKicker) starterKicker.textContent = 'Character Profile';
    if (starterTitle) starterTitle.innerHTML = 'Your Chosen <span>Character</span>';
    if (starterSub) starterSub.innerHTML = 'Your character choice is permanently locked.';
    if (genderCardsContainer) genderCardsContainer.classList.add('locked-single');

    if (starterGender === 'female') {
      if (genderCardMale) genderCardMale.classList.add('hidden');
      if (genderCardFemale) genderCardFemale.classList.remove('hidden');
      if (genderSelectCopyFemale) genderSelectCopyFemale.innerHTML = '<b>Chosen Character</b>';
    } else {
      if (genderCardFemale) genderCardFemale.classList.add('hidden');
      if (genderCardMale) genderCardMale.classList.remove('hidden');
      if (genderSelectCopyMale) genderSelectCopyMale.innerHTML = '<b>Chosen Character</b>';
    }

    starterRadios.forEach((radio) => {
      radio.checked = radio.value === starterGender;
      radio.disabled = true;
    });

    if (starterStatus) {
      const label = starterGender === 'female' ? 'Female' : 'Male';
      starterStatus.innerHTML = '<span class="starter-locked-msg">Your chosen character: <strong>' + label + '</strong></span>';
    }

    if (starterConfirmBtn) starterConfirmBtn.classList.add('hidden');
    if (starterCloseBtn) starterCloseBtn.classList.remove('hidden');
  } else {
    if (starterKicker) starterKicker.textContent = 'Step 1';
    if (starterTitle) starterTitle.innerHTML = 'Choose Your <span>Character</span>';
    if (starterSub) starterSub.textContent = 'Pick the starter you\'ll enter Mimic\'s Edge: Echoes of Ghost Town as. This choice is permanent and cannot be changed later.';
    if (genderCardsContainer) genderCardsContainer.classList.remove('locked-single');
    if (genderCardMale) genderCardMale.classList.remove('hidden');
    if (genderCardFemale) genderCardFemale.classList.remove('hidden');
    if (genderSelectCopyMale) genderSelectCopyMale.innerHTML = '<b>Select Male</b>';
    if (genderSelectCopyFemale) genderSelectCopyFemale.innerHTML = '<b>Select Female</b>';

    starterRadios.forEach((radio) => {
      radio.disabled = false;
      radio.checked = radio.value === target;
    });

    if (starterConfirmBtn) starterConfirmBtn.classList.remove('hidden');
    if (starterCloseBtn) starterCloseBtn.classList.add('hidden');
    reflectStarterSelection();
  }

  starterOverlay.classList.remove('hidden');
}

function closeStarterSelection() {
  if (starterOverlay) starterOverlay.classList.add('hidden');
}

function confirmStarterSelection() {
  if (isGenderLocked) {
    closeStarterSelection();
    return;
  }
  const gender = selectedStarterGender();
  if (!gender || !persistStarterChoice(gender)) return;
  const starter = STARTER_BY_GENDER[gender];

  if (!myInventory.includes(starter.id)) myInventory.push(starter.id);
  ensureExclusiveStarterInventory();

  // If the player already has a bought non-starter skin equipped, preserve it!
  const savedSkin = readSavedEquippedSkin();
  const hasCustomSkin = savedSkin && !STARTER_SKIN_IDS.includes(savedSkin) && myInventory.includes(savedSkin);
  const activeSkin = hasCustomSkin ? savedSkin : starter.id;
  persistEquippedSkin(activeSkin);

  if (socket) {
    socket.emit('setGender', {
      gender,
      playerId: persistentPlayerId
    });
    socket.emit('equipSkin', {
      skinId: activeSkin,
      gender,
      starterSkin: starter.id,
      model: starter.file,
      playerId: persistentPlayerId
    });
    socket.emit('requestWallet', persistentPlayerId);
  }

  if (players[myId]) {
    players[myId].equippedSkin = activeSkin;
    if (players[myId].loadout) players[myId].loadout.equippedSkin = activeSkin;
    updatePlayerMeshes();
  }

  refreshStoreUi();
  refreshCharacterPreview();
  closeStarterSelection();
}

function prefetchStarterModel() {
  const id = chosenStarterSkinId || defaultEquippedSkinId();
  loadSkinModel(skinFileForId(id)).catch(() => {});
}

function initStarterSelection() {
  const stored = readStoredStarter();
  starterGender = stored.gender;
  chosenStarterSkinId = stored.skinId;
  hasChosenStarter = !!stored.skinId;
  isGenderLocked = !!stored.locked;

  if (chosenStarterSkinId) {
    if (!myInventory.includes(chosenStarterSkinId)) myInventory.push(chosenStarterSkinId);
    ensureExclusiveStarterInventory();

    const savedSkin = readSavedEquippedSkin();
    if (savedSkin && !STARTER_SKIN_IDS.includes(savedSkin)) {
      myLoadout.equippedSkin = savedSkin;
      myEquippedSkin = savedSkin;
    } else if (!myLoadout.equippedSkin || STARTER_SKIN_IDS.includes(myLoadout.equippedSkin)) {
      myLoadout.equippedSkin = chosenStarterSkinId;
      myEquippedSkin = chosenStarterSkinId;
    }
  }

  starterRadios.forEach((radio) => radio.addEventListener('change', reflectStarterSelection));
  if (starterConfirmBtn) starterConfirmBtn.addEventListener('click', confirmStarterSelection);
  const starterCloseBtn = document.getElementById('starterCloseBtn');
  if (starterCloseBtn) starterCloseBtn.addEventListener('click', closeStarterSelection);
  if (btnCharacter) btnCharacter.addEventListener('click', openStarterSelection);
  window.__openStarterSelection = openStarterSelection;
  if (!hasChosenStarter) openStarterSelection();
  prefetchStarterModel();
}

document.getElementById('btn-skins').addEventListener('click', () => {
  if (!isRegistered) { alert('You must register first to access the Store'); return; }
  openStore();
});
if (btnAuth) { btnAuth.addEventListener('click', () => { openAuthMenu(); }); }
if (btnLogout) { btnLogout.addEventListener('click', logoutUser); }
if (authCloseBtn) authCloseBtn.addEventListener('click', closeAuthMenu);
if (authGuestBtn) {
  authGuestBtn.addEventListener('click', () => {
    isAuthPending = false;
    clearAuth();
    try {
      localStorage.removeItem('prophunt.playerId');
      localStorage.removeItem(LS_EQUIPPED_SKIN);
    } catch (e) {}
    closeAuthMenu();
    resetGuestDefaults();
    if (socket) {
      socket.emit('requestWallet', persistentPlayerId);
    }
  });
}
if (authModalLogoutBtn) { authModalLogoutBtn.addEventListener('click', logoutUser); }
if (authRegisterBtn) {
  authRegisterBtn.addEventListener('click', () => {
    if (!socket) return;
    const username = authUsername ? authUsername.value.trim() : '';
    const password = authPassword ? authPassword.value : '';
    if (!username || !password) { showAuthError('Enter a username and password.'); return; }
    socket.emit('registerAccount', {
      username,
      password,
      playerId: persistentPlayerId,
      gender: starterGender,
      genderLocked: isGenderLocked
    });
  });
}
if (authLoginBtn) {
  authLoginBtn.addEventListener('click', () => {
    if (!socket) return;
    const username = authUsername ? authUsername.value.trim() : '';
    const password = authPassword ? authPassword.value : '';
    if (!username || !password) { showAuthError('Enter a username and password.'); return; }
    socket.emit('loginAccount', { username, password });
  });
}
if (storeCloseBtn) storeCloseBtn.addEventListener('click', closeStore);
if (storeTabShop) storeTabShop.addEventListener('click', () => switchStoreTab('shop'));
if (storeTabInventory) storeTabInventory.addEventListener('click', () => switchStoreTab('inventory'));
bindCharacterHoverPreview();

// 360-Degree Interactive 3D Preview Modal & Buy Confirmation Listeners
if (preview3dCloseBtn) preview3dCloseBtn.addEventListener('click', close3dPreviewModal);
if (storePreviewModal) {
  storePreviewModal.addEventListener('click', (e) => {
    if (e.target === storePreviewModal) close3dPreviewModal();
  });
}

if (preview3dActionBtn) {
  preview3dActionBtn.addEventListener('click', () => {
    if (!active3dPreviewItem) return;
    const item = active3dPreviewItem;
    const equipped = isEquippedItem(item.id);
    const owned = isOwnedItem(item.id);

    if (equipped) return;
    if (owned) {
      const ok = requestEquipItem(item.id);
      if (ok !== false) {
        if (preview3dStatus) {
          preview3dStatus.textContent = `${item.name} equipped!`;
          preview3dStatus.style.color = '#8ee8ff';
        }
        updatePreviewActionButton();
      }
      return;
    }

    // Unowned: open two-step buy confirmation dialog on top of 360 preview
    openBuyConfirmModal(item);
  });
}

if (confirmBuyNoBtn) confirmBuyNoBtn.addEventListener('click', closeBuyConfirmModal);
if (storeBuyConfirmModal) {
  storeBuyConfirmModal.addEventListener('click', (e) => {
    if (e.target === storeBuyConfirmModal) closeBuyConfirmModal();
  });
}

if (confirmBuyYesBtn) {
  confirmBuyYesBtn.addEventListener('click', () => {
    if (!active3dPreviewItem) return;
    const item = active3dPreviewItem;
    closeBuyConfirmModal();

    if (myCoins < item.cost) {
      if (preview3dStatus) {
        preview3dStatus.textContent = `Not enough coins! You need ${item.cost} coins (you have ${myCoins}).`;
        preview3dStatus.style.color = '#ff8a7a';
      }
      return;
    }

    if (preview3dStatus) {
      preview3dStatus.textContent = 'Purchasing...';
      preview3dStatus.style.color = '#ffd700';
    }

    const itemCost = (item.cost !== undefined ? item.cost : item.price) || 0;
    const buyPayload = {
      id: item.id,
      itemId: item.id,
      weaponId: item.id,
      skinId: item.id,
      category: item.slot || item.type,
      type: item.type,
      cost: itemCost,
      price: itemCost,
      playerId: persistentPlayerId
    };
    console.log('[buy-client] sending:', JSON.stringify(buyPayload));
    if (item.type === 'skin') socket.emit('buySkin', buyPayload);
    else socket.emit('buyItem', buyPayload);
  });
}

// 360-degree interactive mouse/pointer drag rotation
if (preview3dCanvasContainer) {
  preview3dCanvasContainer.addEventListener('pointerdown', (e) => {
    isPreview3dDragging = true;
    preview3dPointerStart = { x: e.clientX, y: e.clientY };
    try { preview3dCanvasContainer.setPointerCapture(e.pointerId); } catch (err) {}
  });

  preview3dCanvasContainer.addEventListener('pointermove', (e) => {
    if (!isPreview3dDragging || !preview3dPivot) return;
    const dx = e.clientX - preview3dPointerStart.x;
    const dy = e.clientY - preview3dPointerStart.y;
    preview3dPivot.rotation.y += dx * 0.009;
    preview3dPivot.rotation.x = Math.max(-0.6, Math.min(0.6, preview3dPivot.rotation.x + dy * 0.009));
    preview3dPointerStart = { x: e.clientX, y: e.clientY };
  });

  const stopPreviewDrag = (e) => {
    isPreview3dDragging = false;
    try { preview3dCanvasContainer.releasePointerCapture(e.pointerId); } catch (err) {}
  };
  preview3dCanvasContainer.addEventListener('pointerup', stopPreviewDrag);
  preview3dCanvasContainer.addEventListener('pointercancel', stopPreviewDrag);
}

async function syncStoreCatalogFromServer() {
  try {
    const res = await fetch('/api/store-weapons');
    if (res.ok) {
      const list = await res.json();
      if (Array.isArray(list)) {
        for (const w of list) {
          const displayName = formatWeaponDisplayName(w.id || w.file) || w.name;
          const isLeg = isLegendaryWeapon(w);
          if (!STORE_CATALOG[w.id]) {
            STORE_CATALOG[w.id] = Object.assign({
              file: w.file || (w.id + '.glb'),
              color: null,
              stats: w.stats || (isLeg ? 'Legendary weaponry.' : 'Standard ordnance.')
            }, w, { name: displayName, isLegendary: isLeg });
          } else {
            if (w.thumb) STORE_CATALOG[w.id].thumb = w.thumb;
            if (w.file) STORE_CATALOG[w.id].file = w.file;
            STORE_CATALOG[w.id].name = displayName;
            if (w.cost !== undefined) STORE_CATALOG[w.id].cost = w.cost;
            STORE_CATALOG[w.id].isLegendary = isLeg;
            if (w.type) STORE_CATALOG[w.id].type = w.type;
            if (w.slot) STORE_CATALOG[w.id].slot = w.slot;
          }
        }
        STORE_ITEM_IDS = Object.keys(STORE_CATALOG);
        refreshStoreUi();
      }
    }
  } catch (e) {}
}
syncStoreCatalogFromServer();
STORE_ITEM_IDS.forEach((itemId) => {
  const btn = document.getElementById(`storeBuy-${itemId}`);
  if (btn) btn.addEventListener('click', () => handleStoreAction(itemId));
});
document.getElementById('btn-leaderboard').addEventListener('click', () => { alert('Leaderboard coming soon!'); });
document.getElementById('btn-respawn').addEventListener('click', () => {
  if (!socket) return;
  socket.emit('respawn');
  hideDeathScreen();
  showHud();
});
if (startMatchBtn) startMatchBtn.addEventListener('click', () => { if (socket && isRoomHost && matchState === 'waiting') socket.emit('startMatch'); });
if (copyRoomCodeBtn) copyRoomCodeBtn.addEventListener('click', async () => {
  const code = currentRoomCode;
  if (!code || code.length !== 4) return;
  try {
    await navigator.clipboard.writeText(code);
  } catch (_) {
    const ta = document.createElement('textarea');
    ta.value = code; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (_) {}
    ta.remove();
  }
  copyRoomCodeBtn.textContent = 'Copied!';
  copyRoomCodeBtn.classList.add('copied');
  setTimeout(() => { copyRoomCodeBtn.textContent = 'Copy Code'; copyRoomCodeBtn.classList.remove('copied'); }, 1400);
});

document.getElementById('btn-main-menu').addEventListener('click', leaveMatchToMainMenu);

const btnIgStore = document.getElementById('btn-ig-store');
if (btnIgStore) {
  btnIgStore.addEventListener('click', (event) => {
    event.stopPropagation();
    if (!isRegistered) { alert('You must register first to access the Store'); return; }
    openStore();
  });
}

const btnIgLeave = document.getElementById('btn-ig-leave');
if (btnIgLeave) {
  btnIgLeave.addEventListener('click', (event) => {
    event.stopPropagation();
    leaveMatchToMainMenu();
  });
}

function leaveMatchToMainMenu() {
  if (!socket) return;
  socket.emit('leaveGame');
  hasJoined = false; radarContacts = {}; isDisguised = false; myRole = null; amAlive = true; myHealth = 100;
  hideMatchOver(); stopIntermissionCountdown();
  currentRoomCode = null; isPrivateRoom = false; isRoomHost = false; myIsHost = false;
  setRoomCodeHudText(null);
  if (roomCodeDisplay) roomCodeDisplay.textContent = '—';
  if (roomCodeBar) roomCodeBar.classList.add('hidden');
  if (copyRoomCodeBtn) copyRoomCodeBtn.classList.add('hidden');
  if (lobbyRoom) lobbyRoom.classList.add('hidden');
  socket.emit('requestWallet', persistentPlayerId);
  showMainMenuRoot();
  if (window.__gameMusicController) window.__gameMusicController.syncState();
}

function attachSocketListeners() {
  socket.on('connect', () => {
    const auth = getSavedAuth();
    if (auth && auth.username && auth.sessionToken) {
      socket.auth = { username: auth.username, sessionToken: auth.sessionToken };
      socket.emit('tokenLogin', { username: auth.username, sessionToken: auth.sessionToken });
    }
  });

  socket.on('tokenLoginResult', (data) => {
    isAuthPending = false;
    if (data && data.ok) {
      isRegistered = true;
      if (data.sessionToken) saveAuth(data.username, data.sessionToken);
      sessionStorage.setItem('propHuntPlayerId', data.playerId);
      try { localStorage.setItem('prophunt.playerId', data.playerId); } catch (e) {}
      persistentPlayerId = data.playerId;
      if (data.gender) {
        starterGender = data.gender;
        hasChosenStarter = true;
        chosenStarterSkinId = data.gender === 'female' ? FEMALE_STARTER_ID : MALE_STARTER_ID;
        localStorage.setItem(LS_STARTER_GENDER, data.gender);
        const starter = STARTER_BY_GENDER[data.gender];
        if (starter) {
          localStorage.setItem(LS_STARTER_MODEL, starter.file);
          localStorage.setItem(LS_STARTER_SKIN, starter.id);
          if (data.gender === 'female' && (!myEquippedSkin || myEquippedSkin === MALE_STARTER_ID)) {
            localStorage.setItem(LS_EQUIPPED_SKIN, starter.id);
          }
        }
      }
      if (data.equippedSkin) {
        const cleanSkin = cleanSkinId(data.equippedSkin) || data.equippedSkin;
        myEquippedSkin = cleanSkin;
        myLoadout.equippedSkin = cleanSkin;
        try { localStorage.setItem(LS_EQUIPPED_SKIN, cleanSkin); } catch (e) {}
      }
      if (typeof data.genderLocked === 'boolean') {
        localStorage.setItem(LS_GENDER_LOCKED, data.genderLocked ? 'true' : 'false');
      }
      closeAuthMenu();
      applyWalletPayload(data);
      updateAccountLabel();
    } else {
      if (data && data.valid === false) {
        clearAuth();
        try { localStorage.removeItem('prophunt.playerId'); } catch (e) {}
        resetGuestDefaults();
        openAuthMenu();
      } else {
        showAuthError((data && data.message) || 'Login connection issue. Retrying…');
      }
    }
  });

  socket.on('registerResult', (data) => {
    if (data && data.ok) {
      isAuthPending = false;
      isRegistered = true;
      if (data.sessionToken) saveAuth(data.username, data.sessionToken);
      sessionStorage.setItem('propHuntPlayerId', data.playerId);
      try { localStorage.setItem('prophunt.playerId', data.playerId); } catch (e) {}
      persistentPlayerId = data.playerId;
      if (data.gender) {
        starterGender = data.gender;
        hasChosenStarter = true;
        chosenStarterSkinId = data.gender === 'female' ? FEMALE_STARTER_ID : MALE_STARTER_ID;
        localStorage.setItem(LS_STARTER_GENDER, data.gender);
        const starter = STARTER_BY_GENDER[data.gender];
        if (starter) {
          localStorage.setItem(LS_STARTER_MODEL, starter.file);
          localStorage.setItem(LS_STARTER_SKIN, starter.id);
          if (data.gender === 'female' && (!myEquippedSkin || myEquippedSkin === MALE_STARTER_ID)) {
            localStorage.setItem(LS_EQUIPPED_SKIN, starter.id);
          }
        }
      }
      if (data.equippedSkin) {
        const cleanSkin = cleanSkinId(data.equippedSkin) || data.equippedSkin;
        myEquippedSkin = cleanSkin;
        myLoadout.equippedSkin = cleanSkin;
        try { localStorage.setItem(LS_EQUIPPED_SKIN, cleanSkin); } catch (e) {}
      }
      if (typeof data.genderLocked === 'boolean') {
        localStorage.setItem(LS_GENDER_LOCKED, data.genderLocked ? 'true' : 'false');
      }
      closeAuthMenu();
      applyWalletPayload(data);
      updateAccountLabel();
    } else {
      showAuthError((data && data.message) || 'Registration failed.');
    }
  });

  socket.on('loginResult', (data) => {
    if (data && data.ok) {
      isAuthPending = false;
      isRegistered = true;
      if (data.sessionToken) saveAuth(data.username, data.sessionToken);
      sessionStorage.setItem('propHuntPlayerId', data.playerId);
      try { localStorage.setItem('prophunt.playerId', data.playerId); } catch (e) {}
      persistentPlayerId = data.playerId;
      if (data.gender) {
        starterGender = data.gender;
        hasChosenStarter = true;
        chosenStarterSkinId = data.gender === 'female' ? FEMALE_STARTER_ID : MALE_STARTER_ID;
        localStorage.setItem(LS_STARTER_GENDER, data.gender);
        const starter = STARTER_BY_GENDER[data.gender];
        if (starter) {
          localStorage.setItem(LS_STARTER_MODEL, starter.file);
          localStorage.setItem(LS_STARTER_SKIN, starter.id);
          if (data.gender === 'female' && (!myEquippedSkin || myEquippedSkin === MALE_STARTER_ID)) {
            localStorage.setItem(LS_EQUIPPED_SKIN, starter.id);
          }
        }
      }
      if (data.equippedSkin) {
        const cleanSkin = cleanSkinId(data.equippedSkin) || data.equippedSkin;
        myEquippedSkin = cleanSkin;
        myLoadout.equippedSkin = cleanSkin;
        try { localStorage.setItem(LS_EQUIPPED_SKIN, cleanSkin); } catch (e) {}
      }
      if (typeof data.genderLocked === 'boolean') {
        localStorage.setItem(LS_GENDER_LOCKED, data.genderLocked ? 'true' : 'false');
      }
      closeAuthMenu();
      applyWalletPayload(data);
      updateAccountLabel();
    } else {
      showAuthError((data && data.message) || 'Login failed.');
    }
  });

  socket.on('logoutResult', () => {
    isAuthPending = false;
    isRegistered = false;
    resetGuestDefaults();
  });

  socket.on('genderResult', (data) => {
    if (data && data.ok && data.gender) {
      starterGender = data.gender;
      hasChosenStarter = true;
      isGenderLocked = true;
      try {
        localStorage.setItem(LS_STARTER_GENDER, data.gender);
        localStorage.setItem(LS_GENDER_LOCKED, 'true');
        const starter = STARTER_BY_GENDER[data.gender];
        if (starter) {
          localStorage.setItem(LS_STARTER_MODEL, starter.file);
          localStorage.setItem(LS_STARTER_SKIN, starter.id);
        }
      } catch (e) {}
    }
  });

  socket.on('walletUpdate', (data) => {
    applyWalletPayload(data);
    if (players[myId] && data) {
      if (typeof data.coins === 'number') players[myId].coins = data.coins;
      if (Array.isArray(data.inventory)) players[myId].inventory = data.inventory.slice();
      if (data.loadout) players[myId].loadout = normalizeMyLoadout(data.loadout, players[myId].inventory);
      if (typeof data.equippedSkin === 'string') players[myId].equippedSkin = data.equippedSkin;
      updatePlayerMeshes();
    }
  });

  socket.on('buyResult', (data) => {
    applyWalletPayload(data);
    if (storeStatus) {
      storeStatus.textContent = data && data.ok ? 'Purchase complete. Equip it from the Inventory tab.' : ((data && data.message) || 'Purchase failed.');
      storeStatus.style.color = data && data.ok ? '#8ee8ff' : '#ff8a7a';
    }
    if (active3dPreviewItem) {
      if (data && data.ok) {
        if (preview3dStatus) {
          preview3dStatus.textContent = 'Purchase successful! Click Equip to equip it.';
          preview3dStatus.style.color = '#8ee8ff';
        }
        updatePreviewActionButton();
      } else {
        if (preview3dStatus) {
          preview3dStatus.textContent = (data && data.message) || 'Purchase failed.';
          preview3dStatus.style.color = '#ff8a7a';
        }
      }
    }
  });

  socket.on('equipResult', (data) => {
    applyWalletPayload(data);
    if (storeStatus) {
      storeStatus.textContent = data && data.ok ? (data.itemId ? `${(STORE_CATALOG[data.itemId] && STORE_CATALOG[data.itemId].name) || 'Item'} equipped.` : 'Item equipped.') : ((data && data.message) || 'Could not equip.');
      storeStatus.style.color = data && data.ok ? '#8ee8ff' : '#ff8a7a';
    }
    if (active3dPreviewItem) {
      updatePreviewActionButton();
    }
    if (data && data.ok) {
      const rawSkin = (data.loadout && data.loadout.equippedSkin) || data.equippedSkin || data.itemId;
      const cleanSkin = cleanSkinId(rawSkin) || rawSkin;
      if (cleanSkin && STORE_CATALOG[cleanSkin] && STORE_CATALOG[cleanSkin].type === 'skin') {
        persistEquippedSkin(cleanSkin);
        loadSkinModel(skinFileForId(cleanSkin)).catch(() => {});
      }
      if (players[myId]) {
        players[myId].equippedSkin = cleanSkin || players[myId].equippedSkin;
        players[myId].skinId = cleanSkin || players[myId].skinId;
        if (data.loadout) players[myId].loadout = normalizeMyLoadout(data.loadout, players[myId].inventory);
      }
      const myMesh = playerMeshes[myId];
      if (myMesh && !players[myId]?.isProp && cleanSkin) {
        attachSkinToPlayer(myId, myMesh, cleanSkin);
      }
      updatePlayerMeshes();
      updateWeaponHud();
      refreshStoreUi();
      refreshCharacterPreview();
    }
  });

  socket.on('equipLoadoutWeaponResult', (data) => {
    if (data && data.ok) {
      if (data.equippedLoadout) {
        myEquippedLoadout = cloneEquippedLoadout(data.equippedLoadout);
        try { localStorage.setItem(LS_EQUIPPED_LOADOUT, JSON.stringify(myEquippedLoadout)); } catch (e) {}
      }
      if (data.loadout) {
        myLoadout.primaryGun = myEquippedLoadout.hunter.primary;
        myLoadout.secondaryGun = myEquippedLoadout.hunter.secondary;
        myLoadout.primaryKnife = myEquippedLoadout.prop.primary;
        myLoadout.secondaryKnife = myEquippedLoadout.prop.secondary;
      }
      applyWalletPayload(data);
      renderDedicatedLoadoutSlots();
      refreshInventoryUi();
      refreshCharacterPreview();
      updateWeaponHud();
      if (hasJoined && amAlive && matchState === 'playing') {
        updateLocalFirstPersonWeaponModel();
        updateRemotePlayerWeaponModel(myId);
      }
    } else if (data && !data.ok && data.message) {
      if (storeStatus) {
        storeStatus.textContent = data.message;
        storeStatus.style.color = '#ff8a7a';
      }
    }
  });

  function handleWeaponSwitchedEvent(data) {
    if (!data || !data.id) return;
    const targetId = data.id;
    const newSlot = data.activeWeaponSlot || data.weaponSlot || 'primary';
    const newWeaponId = data.activeWeaponId || data.weaponId;

    if (players && players[targetId]) {
      players[targetId].activeWeaponSlot = newSlot;
      if (newWeaponId) players[targetId].activeWeaponId = newWeaponId;
    }

    if (targetId === myId) {
      if (equippedWeapon !== newSlot) {
        equippedWeapon = newSlot;
        updateWeaponHud();
      }
      updateLocalFirstPersonWeaponModel();
    } else {
      updateRemotePlayerWeaponModel(targetId);
    }
  }

  socket.on('weaponSwitched', handleWeaponSwitchedEvent);
  socket.on('playerWeaponSwitched', handleWeaponSwitchedEvent);
  socket.on('playerWeaponUpdated', handleWeaponSwitchedEvent);

  socket.on('init', (data) => {
    myId = data.id; players = data.players; npcs = data.npcs || {}; props = data.props; map = data.map || [];
    isPrivateRoom = data.matchType === 'private';
    isRoomHost = isPrivateRoom && data.hostId === data.id;
    myIsHost = isPrivateRoom && data.isHost === true;
    const joiningAsWaitingSpectator = data.matchState === 'waiting' || players[myId]?.role === 'waiting';
    currentZone = joiningAsWaitingSpectator ? LOBBY_AREA : (data.zone || (data.world && data.world.zones && data.world.zones.find(z => z.id === players[myId]?.zoneId)) || ZONE_DEFINITIONS.oldCityCenter);
    createZoneVisuals(currentZone); createStagingLobbyVisuals(); closeHostSettings();

    const initZone = data.zone || (players[myId] && ZONE_DEFINITIONS[players[myId].zoneId]) || ZONE_DEFINITIONS.oldCityCenter;
    roomSettingsZoneId = initZone.id; lobbyMapName = initZone.name;
    if (typeof data.timeLimit === 'number') selectedTimeLimit = data.timeLimit;
    if (typeof data.hunterFogDistance === 'number') window.__activeHunterFog = data.hunterFogDistance;
    if (typeof data.propFogDistance === 'number') window.__activePropFog = data.propFogDistance;
    if (!joiningAsWaitingSpectator) {
      restoreInGameFog();
    }
    currentRoomCode = data.roomCode || null;
    if (roomCodeDisplay) roomCodeDisplay.textContent = currentRoomCode ? currentRoomCode : 'Public Match';
    if (data.matchState === 'waiting') setRoomCodeHudText(currentRoomCode);
    else setRoomCodeHudText(null);

    if (typeof data.timeLeft === 'number') timeLeft = data.timeLeft;
    if (typeof data.originalDuration === 'number') originalDuration = data.originalDuration;
    if (data.matchState) matchState = data.matchState;
    if (typeof data.timeOfDay === 'number') {
      if (typeof data.cycleDurationMs === 'number' && data.cycleDurationMs > 0) {
        clientCycleDurationMs = data.cycleDurationMs;
      }
      clientTimeOfDay = ((data.timeOfDay % 1.0) + 1.0) % 1.0;
      hasReceivedTimeSync = true;
    }
    updateTimerDisplay();
    if (matchState !== 'ended') hideMatchOver();

    if (data.world) {
      worldWidth = data.world.width; worldHeight = data.world.height;
      if (floorMesh) {
        scene.remove(floorMesh);
        const newGeo = new THREE.PlaneGeometry(worldWidth, worldHeight);
        floorMesh.geometry.dispose(); floorMesh.geometry = newGeo;
        floorMesh.position.set(worldWidth / 2, 0, worldHeight / 2);
        scene.add(floorMesh);
      }
      if (gridHelper) {
        scene.remove(gridHelper);
        gridHelper = new THREE.GridHelper(Math.max(worldWidth, worldHeight), Math.max(worldWidth, worldHeight) / GRID_SIZE, 0x000000, 0x000000);
        gridHelper.material.opacity = 0.08; gridHelper.material.transparent = true;
        gridHelper.position.set(worldWidth / 2, 0.2, worldHeight / 2);
        scene.add(gridHelper);
      }
    }
    updateMapInfo();

    const me = players[myId];
    if (me) {
      localX = me.x; localZ = me.z; myRole = me.role; amAlive = me.alive; myHealth = me.health || 100;
      if (typeof me.coins === 'number') myCoins = me.coins;
      applyLoadoutState(Array.isArray(me.inventory) ? me.inventory : undefined, me.loadout || (typeof data.loadout === 'object' ? data.loadout : null));
      if (typeof me.equippedSkin === 'string') myEquippedSkin = myLoadout.equippedSkin;
      if (typeof me.isRegistered === 'boolean') isRegistered = me.isRegistered;
      if (me.username) myUsername = me.username;
      if (me.displayName) myDisplayName = me.displayName;
      refreshStoreUi(); updateAccountLabel();
      velocityY = 0; isGrounded = true; lastSentX = lastSentY = lastSentZ = null;
      camera.position.set(localX, PLAYER_EYE_HEIGHT, localZ);
      resetFloorTracking();
      const constrained = constrainPosition(localX, localZ, PLAYER_RADIUS);
      localX = constrained.x; localZ = constrained.z;
      camera.position.set(localX, PLAYER_EYE_HEIGHT, localZ);
      resetFloorTracking();
    }

    for (const [pId, pData] of Object.entries(players)) {
      if (pId !== myId) getOrCreatePlayerMesh(pId, pData);
      if (pData && pData.disguise) {
        applyPlayerDisguise(pId, pData.disguise);
      }
    }
    rebuildMapMeshes(); rebuildPropMeshes(); updatePlayerMeshes(); updateNPCMeshes(); clearTracers();
    if (data.disguiseProps) setDisguiseProps(data.disguiseProps);
    resetCombatState(); updateRoleDisplay(); updateHealthDisplay(); updateLobbyStats(); updateLobbyUi(); updateDisguiseHotbarVisibility();
  });

  socket.on('joinError', (err) => {
    hasJoined = false; currentRoomCode = null; isPrivateRoom = false; isRoomHost = false; myIsHost = false;
    setRoomCodeHudText(null); showMainMenuRoot();
    showJoinError(err && err.message ? err.message : 'Could not join that match.');
    flashRoomCodeError();
  });

  socket.on('hostChanged', (data) => {
    const newHostId = data && data.hostId;
    if (!newHostId) return;
    const iAmNewHost = isPrivateRoom && newHostId === myId;
    isRoomHost = iAmNewHost; myIsHost = iAmNewHost;
    if (players[newHostId]) players[newHostId].isHost = true;
    updateLobbyUi();
  });

  socket.on('playerJoined', (data) => {
    if (!data || !data.id) return;
    players[data.id] = data.player;
    if (data.id !== myId && data.player) {
      console.log('[skin-sync]', data.player.username, 'equippedSkin:', data.player.equippedSkin);
      getOrCreatePlayerMesh(data.id, data.player);
      if (data.player.disguise) {
        applyPlayerDisguise(data.id, data.player.disguise);
      }
    }
    updatePlayerMeshes(); updateLobbyStats();
  });

  socket.on('lootCollected', (amount) => {
    const popup = document.createElement('div');
    popup.textContent = `+${amount} Coins!`;
    popup.style.position = 'fixed'; popup.style.top = '55%'; popup.style.left = '50%';
    popup.style.transform = 'translate(-50%, -50%)'; popup.style.color = '#ffd700';
    popup.style.font = 'bold 36px monospace'; popup.style.textShadow = '0 2px 10px rgba(0,0,0,0.9)';
    popup.style.pointerEvents = 'none'; popup.style.zIndex = '9999'; popup.style.transition = 'all 1.5s ease-out';
    document.body.appendChild(popup);
    requestAnimationFrame(() => { popup.style.top = '40%'; popup.style.opacity = '0'; });
    setTimeout(() => popup.remove(), 1500);
  });

  socket.on('npcAttack', (data) => {
    const npcId = (data && typeof data === 'object') ? (data.npcId || data.id) : data;
    const mesh = npcMeshes[npcId]; const mixer = npcMixers[npcId];
    if (!mesh || !mixer) return;
    const ud = mesh.userData;
    if (!ghoulTemplate || !ghoulTemplate.animations || ghoulTemplate.animations.length === 0) return;

    const attackClip = ghoulTemplate.animations[0];
    if (!attackClip) return;
    const attackAction = mixer.clipAction(attackClip);
    const activeLocomotion = ud.currentAction || ud.activeAction || ud.walkAction;

    attackAction.setLoop(THREE.LoopOnce); attackAction.clampWhenFinished = true;
    attackAction.reset(); attackAction.enabled = true; attackAction.setEffectiveWeight(1.0);
    attackAction.setEffectiveTimeScale(1.0); attackAction.play();

    if (activeLocomotion && activeLocomotion !== attackAction) {
      attackAction.crossFadeFrom(activeLocomotion, 0.2, false);
    }
    ud.attacking = true;
    if (ud.attackFinishedHandler) { mixer.removeEventListener('finished', ud.attackFinishedHandler); ud.attackFinishedHandler = null; }

    ud.attackFinishedHandler = function onAttackFinished(e) {
      if (e.action === attackAction) {
        mixer.removeEventListener('finished', ud.attackFinishedHandler);
        ud.attackFinishedHandler = null; ud.attacking = false;
        if (!ud.isDead) {
          const resumeAction = ud.activeAction || ud.currentAction || ud.walkAction;
          if (resumeAction) {
            resumeAction.reset(); resumeAction.enabled = true; resumeAction.setEffectiveWeight(1.0);
            resumeAction.setEffectiveTimeScale(1.0); resumeAction.play();
            resumeAction.crossFadeFrom(attackAction, 0.2, false);
            ud.currentAction = resumeAction;
          }
        }
      }
    };
    mixer.addEventListener('finished', ud.attackFinishedHandler);
  });

  socket.on('npcDied', (data) => {
    const npcId = (data && typeof data === 'object') ? (data.npcId || data.id) : data;
    const mesh = npcMeshes[npcId]; const mixer = npcMixers[npcId];
    if (!mesh || !mixer) return;
    const ud = mesh.userData;
    ud.isDead = true; ud.attacking = false;
    if (ud.attackFinishedHandler) { mixer.removeEventListener('finished', ud.attackFinishedHandler); ud.attackFinishedHandler = null; }
    if (ud.walkAction) ud.walkAction.stop();
    if (ud.runAction) ud.runAction.stop();
    if (ud.heavyBreatheAction) ud.heavyBreatheAction.stop();
    if (ud.slowBreatheAction) ud.slowBreatheAction.stop();
    const deathAction = ud.deathAction || (ghoulTemplate && ghoulTemplate.animations && ghoulTemplate.animations[1] ? mixer.clipAction(ghoulTemplate.animations[1]) : null);
    if (deathAction) {
      deathAction.setLoop(THREE.LoopOnce); deathAction.clampWhenFinished = true;
      deathAction.reset(); deathAction.enabled = true; deathAction.setEffectiveWeight(1.0);
      deathAction.setEffectiveTimeScale(1.0); deathAction.play();
      ud.currentAction = deathAction; ud.activeAction = deathAction;
    }
  });

  socket.on('stateUpdate', (data) => {
    const wasAlive = amAlive;
    const oldPlayers = players || {};
    players = data.players; npcs = data.npcs || {}; lootDrops = data.lootDrops || {};
    for (const [pId, pData] of Object.entries(players)) {
      const mesh = playerMeshes[pId];
      const hadDisguise = Boolean(
        oldPlayers[pId]?.disguise ||
        oldPlayers[pId]?.currentDisguiseName ||
        oldPlayers[pId]?.isProp ||
        mesh?.userData?.isDisguised ||
        (mesh?.userData?.disguiseContainer && mesh.userData.disguiseContainer.children.length > 0) ||
        (mesh?.disguiseContainer && mesh.disguiseContainer.children.length > 0)
      );

      if (!pData.disguise) {
        pData.disguise = null;
        pData.currentDisguiseName = null;
        if (hadDisguise) {
          applyPlayerDisguise(pId, null);
        }
      } else {
        if (pData.currentDisguiseName === undefined) {
          pData.currentDisguiseName = (pData.disguise && (pData.disguise.propName || pData.disguise.name)) || null;
        }
      }
      if (pData.disguiseLoadToken === undefined) {
        pData.disguiseLoadToken = (oldPlayers[pId] && oldPlayers[pId].disguiseLoadToken) || (playerMeshes[pId] && playerMeshes[pId].userData.disguiseLoadToken) || 0;
      }
    }
    if (!players[myId]) return;
    const me = players[myId];
    isDisguised = Boolean(me.isProp && me.disguise);
    if (!me.disguise) {
      propTargetEyeHeight = STANDING_EYE_HEIGHT;
    }
    myRole = me.role;
    amAlive = me.alive;
    myHealth = me.health != null ? me.health : (me.hp != null ? me.hp : myHealth);
    myIsPropHealing = !!me.isPropHealing;
    myIsPassiveHealing = !!me.isPassiveHealing;
    myIsHealing = !!me.isHealing;
    if (typeof me.healCooldownRemaining === 'number') {
      myHealCooldownRemaining = me.healCooldownRemaining;
    }

    updateRoleDisplay(); updateHealthDisplay();

    if (!wasAlive && amAlive) {
      localX = players[myId].x; localZ = players[myId].z; velocityY = 0; isGrounded = true; lastSentX = lastSentY = lastSentZ = null;
      camera.position.set(localX, PLAYER_EYE_HEIGHT, localZ); resetFloorTracking();
      const constrained = constrainPosition(localX, localZ, PLAYER_RADIUS);
      localX = constrained.x; localZ = constrained.z;
      camera.position.set(localX, PLAYER_EYE_HEIGHT, localZ); resetFloorTracking();
      myHealth = 100; updateHealthDisplay(); hideDeathScreen(); showHud();
      equippedWeapon = 'primary';
      updateWeaponHud();
      updateLocalFirstPersonWeaponModel();
      if (socket) socket.emit('switchWeapon', { slot: 'primary' });
    }

    updatePlayerMeshes(); updateNPCMeshes(); updateLootMeshes(); updateLobbyStats();
  });

  socket.on('playerLeft', (id) => {
    delete players[id]; delete radarContacts[id]; removePlayerMesh(id); updateLobbyStats();
  });

  socket.on('playerMoved', (data) => {
    if (!data || !data.id || data.id === myId) return;
    const existingPlayer = players[data.id];
    const hadDisguise = Boolean(existingPlayer?.disguise || existingPlayer?.currentDisguiseName || existingPlayer?.isProp);
    if (!players[data.id]) {
      players[data.id] = data;
    } else {
      Object.assign(players[data.id], data);
    }
    const mesh = playerMeshes[data.id];
    const meshIsDisguised = Boolean(
      mesh?.userData?.isDisguised ||
      mesh?.userData?.disguiseMesh ||
      (mesh?.userData?.disguiseContainer && mesh.userData.disguiseContainer.children.length > 0) ||
      (mesh?.disguiseContainer && mesh.disguiseContainer.children.length > 0)
    );

    if (!data.disguise) {
      players[data.id].disguise = null;
      players[data.id].currentDisguiseName = null;
      if (hadDisguise || meshIsDisguised) {
        applyPlayerDisguise(data.id, null);
      }
    } else if (data.disguise && (!mesh?.userData?.isDisguised || mesh?.userData?.currentDisguiseName !== (data.disguise.propName || data.disguise.name))) {
      applyPlayerDisguise(data.id, data.disguise);
    }

    const updatedMesh = getOrCreatePlayerMesh(data.id, players[data.id]);
    if (updatedMesh) {
      updatedMesh.visible = data.alive !== false;
      updatedMesh.frustumCulled = false;
    }
  });

  socket.on('playerSkinUpdated', (data) => {
    if (!data || !data.id) return;
    const rawSkin = data.equippedSkin || data.skinId || (data.player && (data.player.equippedSkin || data.player.skinId));
    if (!rawSkin) return;
    const skin = cleanSkinId(rawSkin) || rawSkin;
    if (players[data.id]) {
      players[data.id].equippedSkin = skin;
      players[data.id].skinId = skin;
      if (players[data.id].loadout) players[data.id].loadout.equippedSkin = skin;
    }
    if (data.id === myId) {
      myEquippedSkin = skin;
      myLoadout.equippedSkin = skin;
      persistEquippedSkin(skin);
      refreshCharacterPreview();
      const myMesh = playerMeshes[myId];
      if (myMesh && !players[myId]?.isProp) {
        attachSkinToPlayer(myId, myMesh, skin);
      }
    } else {
      let mesh = playerMeshes[data.id];
      if (!mesh && players[data.id]) {
        mesh = getOrCreatePlayerMesh(data.id, players[data.id]);
      }
      if (players[data.id]) {
        console.log('[skin-sync]', players[data.id].username, 'equippedSkin:', skin);
      }
      if (mesh && !players[data.id]?.isProp) {
        attachSkinToPlayer(data.id, mesh, skin);
      }
    }
    updatePlayerMeshes();
  });

  socket.on('playerDisguised', (data) => {
    if (!data || !data.id) return;
    const isMe = data.id === myId;
    if (isMe) {
      isDisguised = Boolean(data.isProp && data.disguise);
      if (!data.disguise) {
        propTargetEyeHeight = STANDING_EYE_HEIGHT;
      }
    }
    if (players[data.id]) {
      players[data.id].isProp = Boolean(data.isProp && data.disguise);
      players[data.id].propId = data.disguise ? (data.propType || data.propId || (data.disguise.propName || data.disguise.name)) : null;
      players[data.id].disguise = data.disguise || null;
      if (!data.disguise) {
        players[data.id].currentDisguiseName = null;
      }
    }
    if (data.disguise) {
      applyPlayerDisguise(data.id, data.disguise);
    } else {
      applyPlayerDisguise(data.id, null);
    }
    updatePlayerMeshes();
  });

  socket.on('fireTracer', (tracer) => { spawnTracer(tracer); });
  socket.on('leaderboardUpdate', (entries) => { renderLeaderboard(entries); });
  socket.on('radarData', (data) => {
    radarContacts = {};
    for (const contact of data.realtime || []) radarContacts[contact.id] = contact;
  });

  socket.on('hit', (data) => {
    myHealth = data.health != null ? data.health : (data.hp != null ? data.hp : myHealth);
    damageFlashAlpha = 0.75;
    if (myRole === 'prop' && myIsPropHealing) {
      healInterruptedUntil = performance.now() + 2000;
      myIsPropHealing = false;
      myIsHealing = false;
    }
    cancelHeal();
    if (data.disguiseBroken) {
      disguiseBreakNotification = performance.now();
      isDisguised = false;
      propTargetEyeHeight = STANDING_EYE_HEIGHT;
      applyPlayerDisguise(myId, null);
    }
    if (data.wasMelee) damageFlashAlpha = 0.85;
    updateHealthDisplay();
  });

  socket.on('healInterrupted', () => {
    healInterruptedUntil = performance.now() + 2000;
    myIsPropHealing = false;
    myIsHealing = false;
    updateHealthDisplay();
  });

  socket.on('disguiseBroken', (data) => {
    myHealth = data.health != null ? data.health : (data.hp != null ? data.hp : myHealth);
    damageFlashAlpha = 0.8;
    disguiseBreakNotification = performance.now();
    isDisguised = false;
    propTargetEyeHeight = STANDING_EYE_HEIGHT;
    applyPlayerDisguise(myId, null);
    if (myRole === 'prop' && myIsPropHealing) {
      healInterruptedUntil = performance.now() + 2000;
      myIsPropHealing = false;
      myIsHealing = false;
    }
    cancelHeal();
    updateHealthDisplay();
  });

  socket.on('meleeHit', () => { triggerMeleeHitIndicator(); });
  socket.on('meleeMiss', () => {});
  socket.on('meleeDamaged', () => {
    damageFlashAlpha = 0.85;
    if (myRole === 'prop' && myIsPropHealing) {
      healInterruptedUntil = performance.now() + 2000;
      myIsPropHealing = false;
      myIsHealing = false;
    }
    cancelHeal();
    updateHealthDisplay();
  });

  socket.on('died', () => {
    amAlive = false; radarContacts = {}; isAiming = false; cancelHeal(); isCrouching = false;
    if (fpsWeaponGroup) fpsWeaponGroup.visible = false;
    updateWeaponHud(); updateRoleDisplay(); updateHealthDisplay(); showDeathScreen();
    updateDisguiseHotbarVisibility();
  });

  socket.on('timeUpdate', (data) => {
    if (typeof data.timeLeft === 'number') timeLeft = data.timeLeft;
    if (typeof data.timeLimit === 'number') { originalDuration = data.timeLimit; selectedTimeLimit = data.timeLimit; }
    else if (typeof data.originalDuration === 'number') originalDuration = data.originalDuration;
    if (data.state) matchState = data.state;
    if (typeof data.intermissionSeconds === 'number') intermissionSeconds = data.intermissionSeconds;
    if (matchState === 'waiting' && currentZone.id !== LOBBY_AREA.id) { currentZone = LOBBY_AREA; updateMapInfo(); createZoneVisuals(currentZone); }
    updateTimerDisplay(); updateLobbyUi();
  });

  socket.on('timeSync', (data) => {
    if (data && typeof data.timeOfDay === 'number') {
      reconcileTimeOfDay(data.timeOfDay, data.cycleDurationMs);
    }
  });

  socket.on('roomSettingsChanged', (data) => {
    const zone = data.zone || (data.zoneId && ZONE_DEFINITIONS[data.zoneId]) || ZONE_DEFINITIONS.oldCityCenter;
    roomSettingsZoneId = zone.id; lobbyMapName = zone.name;
    if (typeof data.timeLimit === 'number') {
      selectedTimeLimit = data.timeLimit; originalDuration = data.timeLimit;
      if (matchState === 'waiting') timeLeft = data.timeLimit;
    }
    if (typeof data.hunterFogDistance === 'number') window.__activeHunterFog = data.hunterFogDistance;
    if (typeof data.propFogDistance === 'number') window.__activePropFog = data.propFogDistance;
    if (data.disguiseProps) setDisguiseProps(data.disguiseProps);
    syncHostSettingsSelects(); updateMapInfo(); updateTimerDisplay(); updateLobbyUi();
    updateDisguiseHotbarVisibility();
    if (matchState !== 'waiting') {
      restoreInGameFog();
    }
  });

  socket.on('matchOver', (data) => {
    cancelHeal(); isCrouching = false;
    const winner = data.winner || 'PROPS'; const lb = Array.isArray(data.leaderboard) ? data.leaderboard : [];
    showMatchOver(winner, lb, data.intermissionSeconds || 10);
    if (window.__gameMusicController) window.__gameMusicController.syncState();
    updateDisguiseHotbarVisibility();
  });

  socket.on('matchEnd', (data) => {
    cancelHeal(); isCrouching = false;
    const winner = data.winner || 'PROPS'; const lb = Array.isArray(data.leaderboard) ? data.leaderboard : [];
    showMatchOver(winner, lb, 10);
    if (window.__gameMusicController) window.__gameMusicController.syncState();
    updateDisguiseHotbarVisibility();
  });

  socket.on('disguiseProps', (props) => {
    setDisguiseProps(props);
  });

  socket.on('matchStarted', (data) => {
    stopLobbyZombieRoar();
    hideMatchOver(); hideDeathScreen(); stopIntermissionCountdown(); closeHostSettings();
    matchState = data.state || 'playing';
    if (matchState !== 'waiting') {
      if (roomCodeBar) roomCodeBar.classList.add('hidden');
      if (copyRoomCodeBtn) copyRoomCodeBtn.classList.add('hidden');
      if (lobbyRoom) lobbyRoom.classList.add('hidden');
      setRoomCodeHudText(null);
    }
    if (window.__gameMusicController) window.__gameMusicController.syncState();
    if (typeof data.timeLeft === 'number') timeLeft = data.timeLeft;
    if (typeof data.originalDuration === 'number') originalDuration = data.originalDuration;
    if (typeof data.timeLimit === 'number') selectedTimeLimit = data.timeLimit;
    if (typeof data.hunterFogDistance === 'number') window.__activeHunterFog = data.hunterFogDistance;
    if (typeof data.propFogDistance === 'number') window.__activePropFog = data.propFogDistance;
    if (typeof data.timeOfDay === 'number') {
      reconcileTimeOfDay(data.timeOfDay, data.cycleDurationMs);
    }
    if (data.players) players = data.players;
    const me = players[myId];
    const shouldUseLobby = matchState === 'waiting' || (me && me.role === 'waiting');
    const serverDistrictZone = data.zone || (me && me.zone) || (me && ZONE_DEFINITIONS[me.zoneId]) || ZONE_DEFINITIONS.oldCityCenter;
    currentZone = shouldUseLobby ? LOBBY_AREA : serverDistrictZone;
    updateMapInfo(); createZoneVisuals(currentZone);

    if (!shouldUseLobby) {
      restoreInGameFog();
    }

    if (me) {
      myRole = me.role; amAlive = me.alive; myHealth = me.health != null ? me.health : 100; isDisguised = me.isProp;
      applyLoadoutState(Array.isArray(me.inventory) ? me.inventory : undefined, me.loadout);
      localX = me.x; localZ = me.z; velocityY = 0; isGrounded = true; lastSentX = lastSentY = lastSentZ = null;
      camera.position.set(localX, PLAYER_EYE_HEIGHT, localZ); resetFloorTracking();
      const constrained = constrainPosition(localX, localZ, PLAYER_RADIUS);
      localX = constrained.x; localZ = constrained.z;
      camera.position.set(localX, PLAYER_EYE_HEIGHT, localZ); resetFloorTracking();
    }

    for (const [pId, pData] of Object.entries(players)) {
      if (pId !== myId) getOrCreatePlayerMesh(pId, pData);
      if (pData && pData.disguise) {
        applyPlayerDisguise(pId, pData.disguise);
      }
    }
    if (data.disguiseProps) setDisguiseProps(data.disguiseProps);
    resetCombatState();
    if (socket) socket.emit('switchWeapon', { slot: 'primary' });
    updatePlayerMeshes(); updateRoleDisplay(); updateHealthDisplay(); updateLobbyStats(); showHud(); updateTimerDisplay(); updateLobbyUi();
    updateDisguiseHotbarVisibility();
  });
}

// ----------------------------------------------------
// Keyboard listeners (Fixed to prevent Undefined crashes)
// ----------------------------------------------------
window.addEventListener('keydown', (event) => {
  if (!event.key) return; // Safety check
  if (event.key === 'Tab' || event.code === 'Tab') {
    if (isPropHotbarActive() && !isInputOrModalActive()) {
      event.preventDefault();
      cycleDisguiseProp(event.shiftKey ? -1 : 1);
      return;
    }
  }
  const key = event.key.toLowerCase();
  if (key in keys) { keys[key] = true; }
  if (event.code === 'Space') { keys.space = true; if (hasJoined && amAlive) { event.preventDefault(); } }
  if (key === 'e') { tryToggleDisguise(); }
  if (key === 'f' && nearLobbyComputer && myIsHost && !hostSettingsOpen) { event.preventDefault(); openHostSettings(); }
  if ((key === 'c' || key === 'control') && hasJoined && amAlive) { isCrouching = true; }
  if (key === 'h' && hasJoined && amAlive) { triggerPropHeal(); }
  if (key === '1' && hasJoined && amAlive) { switchWeapon('primary'); }
  if (key === '2' && hasJoined && amAlive) { switchWeapon('secondary'); }
  if ((event.code === 'KeyR' || key === 'r') && hasJoined && amAlive) {
    const isCurrentlyDisguised = isDisguised || Boolean(players[myId]?.currentDisguiseName) || Boolean(players[myId]?.disguise);
    if (myRole === 'prop' && isCurrentlyDisguised) {
      event.preventDefault();
      revertToNormalSkin();
      return;
    }
    if (myRole === 'hunter') {
      startReload();
      return;
    }
  }
});

window.addEventListener('keyup', (event) => {
  if (!event.key) return; // Safety check
  const key = event.key.toLowerCase();
  if (key in keys) { keys[key] = false; }
  if (event.code === 'Space') { keys.space = false; }
  if (key === 'c' || key === 'control') { isCrouching = false; }
});

window.addEventListener('wheel', (event) => {
  if (!hasJoined || !amAlive || !controls || !controls.isLocked) return;
  if (isInputOrModalActive()) return;
  if (event.deltaY > 0) {
    switchWeapon('secondary');
  } else if (event.deltaY < 0) {
    switchWeapon('primary');
  }
}, { passive: true });

function resetInputState() {
  keys.w = false; keys.a = false; keys.s = false; keys.d = false; keys.space = false;
  isAiming = false; isCrouching = false; cancelHeal();
}
window.addEventListener('blur', resetInputState);

function onCanvasClick(event) {
  if (event.target.closest('#lockHint') || event.target.closest('#storeOverlay') || event.target.tagName === 'BUTTON') return;
  if (!hasJoined || !amAlive) return;
  if (!mainMenu.classList.contains('hidden') || !deathScreen.classList.contains('hidden')) return;

  // Click on lobby stump/hand model to open host settings when near
  if (myIsHost && !hostSettingsOpen && lobbyComputerGroup && camera) {
    const dist = Math.hypot(localX - LOBBY_COMPUTER_X, localZ - LOBBY_COMPUTER_Z);
    if (dist <= LOBBY_COMPUTER_INTERACT_DISTANCE) {
      const mouse = new THREE.Vector2(
        (event.clientX / window.innerWidth) * 2 - 1,
        -(event.clientY / window.innerHeight) * 2 + 1
      );
      const clickRay = new THREE.Raycaster();
      clickRay.setFromCamera(mouse, camera);
      const hits = clickRay.intersectObject(lobbyComputerGroup, true);
      if (hits.length > 0) {
        openHostSettings();
        return;
      }
    }
  }

  if (!controls.isLocked) { controls.lock(); return; }
}
function attachPointerLockClick() { document.addEventListener('click', onCanvasClick); }

document.addEventListener('mousedown', (event) => {
  if (event.button !== 0 || !controls || !controls.isLocked || !hasJoined || !amAlive) return;

  // Click on lobby stump/hand model while aiming at it
  if (myIsHost && !hostSettingsOpen && lobbyComputerGroup && camera) {
    const dist = Math.hypot(localX - LOBBY_COMPUTER_X, localZ - LOBBY_COMPUTER_Z);
    if (dist <= LOBBY_COMPUTER_INTERACT_DISTANCE) {
      const aimRay = new THREE.Raycaster();
      aimRay.setFromCamera({ x: 0, y: 0 }, camera);
      const hits = aimRay.intersectObject(lobbyComputerGroup, true);
      if (hits.length > 0) {
        event.preventDefault();
        openHostSettings();
        return;
      }
    }
  }
  if (myRole === 'hunter') {
    event.preventDefault();
    handleShoot();
    // Inside your click-to-fire / shooting handler:
    if (hasJoined && amAlive && !hostSettingsOpen) {
      // Optional check: ensure player is a hunter if your game uses roles (e.g., playerRole === 'hunter')
      if (gunshotAudioReady && gunshotSound) {
        if (gunshotSound.isPlaying) {
          gunshotSound.stop(); // Restart sound rapidly if clicking fast
        }
        try {
          gunshotSound.play();
        } catch (e) {}
      }
    }
  }
  else if (myRole === 'prop') {
    if (!isDisguised) {
      event.preventDefault();
      handleMeleeAttack();
    }
  }
});

window.addEventListener('contextmenu', (event) => { event.preventDefault(); });
document.addEventListener('mousedown', (event) => {
  if (event.button === 2) {
    event.preventDefault();
    if (controls && controls.isLocked && hasJoined && amAlive && myRole === 'hunter') {
      isAiming = true;
    } else if (hasJoined && amAlive && myRole === 'prop') {
      if (selectedDisguiseProp) {
        const propName = selectedDisguiseProp.propName || selectedDisguiseProp.name;
        const currentProp = players[myId]?.currentDisguiseName || (playerMeshes[myId] && playerMeshes[myId].userData.currentDisguiseName);
        if (propName && propName !== currentProp) {
          applyPlayerDisguise(myId, selectedDisguiseProp, { emitSocket: true });
        }
      }
    }
  }
});
document.addEventListener('mouseup', (event) => { if (event.button === 2) isAiming = false; });

export function raycastHunterShot(origin, direction, targetPlayerList) {
  if (!camera) return null;
  const rayOrigin = origin ? origin.clone() : camera.position.clone();
  const rayDir = direction ? direction.clone() : tmpDir.clone();
  if (rayDir.lengthSq() < 0.000001) return null;
  rayDir.normalize();

  const hunterRaycaster = new THREE.Raycaster(rayOrigin, rayDir, 0, 6000);

  let closestObstacleDist = Infinity;
  const obstacleObjects = [];
  if (mapGroup && mapGroup.children) {
    for (const c of mapGroup.children) { if (c.visible !== false) obstacleObjects.push(c); }
  }
  if (propGroup && propGroup.children) {
    for (const c of propGroup.children) { if (c.visible !== false) obstacleObjects.push(c); }
  }
  if (obstacleObjects.length > 0) {
    const obsHits = hunterRaycaster.intersectObjects(obstacleObjects, true);
    if (obsHits.length > 0) {
      closestObstacleDist = obsHits[0].distance;
    }
  }

  const playerDict = targetPlayerList || players;
  let closestHit = null;

  for (const [id, targetPlayer] of Object.entries(playerDict)) {
    if (id === myId || !targetPlayer || !targetPlayer.alive || targetPlayer.role !== 'prop') continue;
    const playerObj = playerMeshes[id];
    if (!playerObj || playerObj.visible === false) continue;

    const isDisguised = Boolean(
      targetPlayer.currentDisguiseName ||
      (targetPlayer.disguise && targetPlayer.disguise.propName) ||
      playerObj.currentDisguiseName ||
      playerObj.userData?.currentDisguiseName ||
      playerObj.userData?.isDisguised
    );

    let hits = [];
    if (isDisguised) {
      // Disguised Prop: completely exclude the hidden humanoid character mesh and default player collider from raycasting.
      // Raycast ONLY against active disguise meshes (or tight Box3 collider) inside playerObj.disguiseContainer.
      const disguiseContainer = playerObj.userData?.disguiseContainer || playerObj.disguiseContainer;
      if (disguiseContainer) {
        hits = hunterRaycaster.intersectObject(disguiseContainer, true);
      }
    } else {
      // NOT disguised: raycast against their normal character mesh/hitbox as before.
      const normalTarget = playerObj.userData?.bodyContainer || playerObj.userData?.model || playerObj.userData?.fallbackMesh || playerObj;
      hits = hunterRaycaster.intersectObject(normalTarget, true);
    }

    if (hits.length > 0) {
      const hit = hits[0];
      if (hit.distance < closestObstacleDist) {
        if (!closestHit || hit.distance < closestHit.distance) {
          closestHit = {
            victimId: id,
            distance: hit.distance,
            point: hit.point,
            targetPlayer,
            playerObj,
            isDisguised
          };
        }
      }
    }
  }

  return closestHit;
}
window.raycastHunterShot = raycastHunterShot;

function handleShoot() {
  if (!socket || !hasJoined || matchState !== 'playing' || myRole !== 'hunter' || !amAlive || isReloading) return;
  const weapon = WEAPONS[equippedWeapon]; const now = performance.now();
  if (now - lastShotTimeByWeapon[equippedWeapon] < weapon.fireRateMs) return;
  if (ammo[equippedWeapon] <= 0) { startReload(); return; }

  lastShotTimeByWeapon[equippedWeapon] = now; ammo[equippedWeapon]--; updateWeaponHud();
  triggerWeaponFireFx();
  camera.getWorldDirection(tmpDir);
  if (tmpDir.lengthSq() < 0.000001) return;

  const hitResult = raycastHunterShot();

  socket.emit('shoot', {
    dx: tmpDir.x,
    dy: tmpDir.y,
    dz: tmpDir.z,
    weaponType: equippedWeapon,
    hitTarget: hitResult ? hitResult.victimId : null,
    hitPoint: hitResult ? hitResult.point : null
  });
}

function handleMeleeAttack() {
  const me = players[myId];
  const disguised = Boolean(isDisguised || (me && (me.isProp || me.propId || me.isDisguised || me.disguise)));
  if (!socket || !hasJoined || matchState !== 'playing' || myRole !== 'prop' || !amAlive || disguised) return;
  triggerWeaponFireFx();
  socket.emit('meleeAttack'); triggerMeleeSwingFeedback();
}

function startHeal() {
  triggerPropHeal();
}

function cancelHeal() {
  if (healProgressContainer) healProgressContainer.classList.add('hidden');
  if (healProgressFill) healProgressFill.style.width = '0%';
}

function updateHealProgress() {
  updateHealStatusHud();
}

function switchWeapon(weaponKey) {
  if (!hasJoined || !amAlive) return;
  const targetSlot = (weaponKey === '2' || weaponKey === 'secondary') ? 'secondary' : 'primary';
  if (targetSlot === equippedWeapon) return;

  if (myRole === 'hunter') {
    isReloading = false;
    reloadEndsAt = 0;
  }
  equippedWeapon = targetSlot;
  updateWeaponHud();
  updateLocalFirstPersonWeaponModel();

  if (players && players[myId]) {
    players[myId].activeWeaponSlot = targetSlot;
    const role = myRole === 'prop' ? 'prop' : 'hunter';
    const roleLoadout = (myEquippedLoadout && myEquippedLoadout[role]) || DEFAULT_EQUIPPED_LOADOUT[role];
    players[myId].activeWeaponId = roleLoadout[targetSlot] || DEFAULT_EQUIPPED_LOADOUT[role][targetSlot];
  }

  if (socket) {
    socket.emit('switchWeapon', {
      slot: targetSlot,
      weaponSlot: targetSlot,
      weaponType: targetSlot
    });
  }
}

function startReload() {
  if (!hasJoined || !amAlive || myRole !== 'hunter' || isReloading || ammo[equippedWeapon] >= WEAPONS[equippedWeapon].ammo) return;
  isReloading = true; reloadEndsAt = performance.now() + RELOAD_DURATION_MS; updateWeaponHud();
}

function updateReload() {
  if (!isReloading) return;
  if (performance.now() >= reloadEndsAt) {
    ammo[equippedWeapon] = WEAPONS[equippedWeapon].ammo; isReloading = false; reloadEndsAt = 0; updateWeaponHud();
  }
}

function equippedItemId(slot) {
  if (slot === 'primaryGun') return (myEquippedLoadout && myEquippedLoadout.hunter && myEquippedLoadout.hunter.primary) || myLoadout.primaryGun;
  if (slot === 'secondaryGun') return (myEquippedLoadout && myEquippedLoadout.hunter && myEquippedLoadout.hunter.secondary) || myLoadout.secondaryGun;
  if (slot === 'primaryKnife') return (myEquippedLoadout && myEquippedLoadout.prop && myEquippedLoadout.prop.primary) || myLoadout.primaryKnife;
  if (slot === 'secondaryKnife') return (myEquippedLoadout && myEquippedLoadout.prop && myEquippedLoadout.prop.secondary) || myLoadout.secondaryKnife;
  const id = myLoadout[slot];
  if (STORE_CATALOG[id] && myInventory.includes(id)) return id;
  return slot === 'equippedSkin' ? defaultEquippedSkinId() : DEFAULT_LOADOUT[slot];
}

function equippedItemName(slot) {
  const item = STORE_CATALOG[equippedItemId(slot)];
  return item ? getItemDisplayName(item) : '—';
}

// ====================================================
// Prop Disguise Thumbnail Generator & Hotbar Logic
// ====================================================
let thumbRenderer = null;
let thumbScene = null;
let thumbCamera = null;
let thumbGltfLoader = null;
const propThumbnailCache = new Map();
const propThumbnailPromises = new Map();
let thumbRenderQueue = Promise.resolve();

function initThumbRenderer() {
  if (thumbRenderer) return;
  try {
    const offCanvas = document.createElement('canvas');
    offCanvas.width = 128;
    offCanvas.height = 128;
    thumbRenderer = new THREE.WebGLRenderer({
      canvas: offCanvas,
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true
    });
    thumbRenderer.setSize(128, 128, false);
    thumbRenderer.setPixelRatio(1);
    thumbRenderer.setClearColor(0x000000, 0);

    thumbScene = new THREE.Scene();
    thumbCamera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);

    const ambient = new THREE.AmbientLight(0xffffff, 1.4);
    thumbScene.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.6);
    keyLight.position.set(3, 4, 5);
    thumbScene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0x88bbff, 0.9);
    fillLight.position.set(-4, 2, -2);
    thumbScene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xffeedd, 0.7);
    rimLight.position.set(0, -3, -3);
    thumbScene.add(rimLight);
  } catch (err) {
    console.error('[PropHotbar] Failed to initialize offscreen thumbnail renderer:', err);
    thumbRenderer = null;
  }
}

function getThumbGltfLoader() {
  if (!thumbGltfLoader) {
    thumbGltfLoader = new GLTFLoader();
    try {
      const dracoLoader = new DRACOLoader();
      dracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.6/');
      thumbGltfLoader.setDRACOLoader(dracoLoader);
    } catch (e) {}
  }
  return thumbGltfLoader;
}

function generatePropThumbnail(modelPath) {
  if (!modelPath) return Promise.resolve(null);
  if (propThumbnailCache.has(modelPath)) {
    return Promise.resolve(propThumbnailCache.get(modelPath));
  }
  if (propThumbnailPromises.has(modelPath)) {
    return propThumbnailPromises.get(modelPath);
  }

  const promise = new Promise((resolve) => {
    initThumbRenderer();
    if (!thumbRenderer || !thumbScene || !thumbCamera) {
      resolve(null);
      return;
    }

    const loader = getThumbGltfLoader();
    const loadUrl = encodeURI(modelPath);
    loader.load(
      loadUrl,
      (gltf) => {
        thumbRenderQueue = thumbRenderQueue.then(() => {
          return new Promise((renderDone) => {
            try {
              const model = gltf.scene;

              const badNodes = [];
              model.traverse((node) => {
                if (node.isLight || node.isCamera) badNodes.push(node);
              });
              badNodes.forEach((node) => node.parent && node.parent.remove(node));

              const box = new THREE.Box3().setFromObject(model);
              const center = new THREE.Vector3();
              box.getCenter(center);
              const size = new THREE.Vector3();
              box.getSize(size);

              model.position.x = -center.x;
              model.position.y = -center.y;
              model.position.z = -center.z;

              const maxDim = Math.max(size.x, size.y, size.z, 0.01);
              const fovRad = (thumbCamera.fov * Math.PI) / 180;
              let dist = (maxDim / 2) / Math.tan(fovRad / 2);
              dist *= 1.35;

              thumbCamera.position.set(dist * 0.75, dist * 0.55, dist * 0.85);
              thumbCamera.near = Math.max(0.01, dist * 0.05);
              thumbCamera.far = dist * 10;
              thumbCamera.lookAt(0, 0, 0);
              thumbCamera.updateProjectionMatrix();

              thumbScene.add(model);
              thumbRenderer.render(thumbScene, thumbCamera);

              const dataUrl = thumbRenderer.domElement.toDataURL('image/png');
              propThumbnailCache.set(modelPath, dataUrl);

              thumbScene.remove(model);
              model.traverse((child) => {
                if (child.isMesh) {
                  if (child.geometry) child.geometry.dispose();
                  if (child.material) {
                    if (Array.isArray(child.material)) {
                      child.material.forEach((m) => m && m.dispose && m.dispose());
                    } else if (child.material.dispose) {
                      child.material.dispose();
                    }
                  }
                }
              });

              resolve(dataUrl);
            } catch (err) {
              console.error('[PropHotbar] Error rendering thumbnail for', modelPath, err);
              resolve(null);
            } finally {
              renderDone();
            }
          });
        }).catch(() => {
          resolve(null);
        });
      },
      undefined,
      (err) => {
        console.warn('[PropHotbar] Failed to load model for thumbnail:', modelPath, err);
        resolve(null);
      }
    );
  });

  propThumbnailPromises.set(modelPath, promise);
  return promise;
}

function isPropHotbarActive() {
  if (!hasJoined || !amAlive || myRole !== 'prop' || matchState !== 'playing') {
    return false;
  }
  if (mainMenu && !mainMenu.classList.contains('hidden')) return false;
  if (deathScreen && !deathScreen.classList.contains('hidden')) return false;
  if (matchOverOverlay && !matchOverOverlay.classList.contains('hidden')) return false;
  return true;
}

function updateDisguiseHotbarVisibility() {
  const container = document.getElementById('propHotbarContainer');
  if (!container) return;
  const active = isPropHotbarActive();
  if (active !== lastPropHotbarActive) {
    lastPropHotbarActive = active;
    container.classList.toggle('hidden', !active);
    if (active) {
      if (currentDisguiseProps.length === 0) {
        setDisguiseProps(DEFAULT_FALLBACK_DISGUISE_PROPS);
      } else {
        renderDisguiseHotbar();
      }
    }
  }
}

function setDisguiseProps(props) {
  if (!Array.isArray(props) || props.length === 0) return;
  currentDisguiseProps = props;
  if (selectedDisguisePropIndex < 0 || selectedDisguisePropIndex >= currentDisguiseProps.length) {
    selectedDisguisePropIndex = 0;
  }
  if (selectedDisguisePropIndex >= 0 && currentDisguiseProps[selectedDisguisePropIndex]) {
    selectedDisguiseProp = currentDisguiseProps[selectedDisguisePropIndex];
    window.selectedDisguiseProp = selectedDisguiseProp;
    currentDisguisePage = Math.floor(selectedDisguisePropIndex / PROPS_PER_PAGE);
  } else {
    selectedDisguiseProp = null;
    window.selectedDisguiseProp = null;
    currentDisguisePage = 0;
  }
  renderDisguiseHotbar();
  lastPropHotbarActive = null;
  updateDisguiseHotbarVisibility();

  props.forEach((p) => {
    if (p && p.modelPath) generatePropThumbnail(p.modelPath);
  });
}

function selectPropByIndex(index) {
  if (!currentDisguiseProps || index < 0 || index >= currentDisguiseProps.length) return;
  selectedDisguisePropIndex = index;
  currentDisguisePage = Math.floor(selectedDisguisePropIndex / PROPS_PER_PAGE);
  selectedDisguiseProp = currentDisguiseProps[selectedDisguisePropIndex];
  window.selectedDisguiseProp = selectedDisguiseProp;
  renderDisguiseHotbar();
}

function cycleDisguiseProp(direction = 1) {
  if (!currentDisguiseProps || currentDisguiseProps.length === 0) {
    setDisguiseProps(DEFAULT_FALLBACK_DISGUISE_PROPS);
  }
  if (!currentDisguiseProps || currentDisguiseProps.length === 0) return;

  if (selectedDisguisePropIndex < 0) {
    selectedDisguisePropIndex = 0;
  } else {
    selectedDisguisePropIndex = (selectedDisguisePropIndex + direction + currentDisguiseProps.length) % currentDisguiseProps.length;
  }
  currentDisguisePage = Math.floor(selectedDisguisePropIndex / PROPS_PER_PAGE);
  selectedDisguiseProp = currentDisguiseProps[selectedDisguisePropIndex];
  window.selectedDisguiseProp = selectedDisguiseProp;
  renderDisguiseHotbar();
}

function renderDisguiseHotbar() {
  const container = document.getElementById('propHotbarContainer');
  if (!container) return;
  const nameEl = document.getElementById('propHotbarName');
  const pageLabelEl = document.getElementById('propHotbarPageLabel');

  const totalProps = currentDisguiseProps.length;
  const totalPages = Math.max(1, Math.ceil(totalProps / PROPS_PER_PAGE));
  if (currentDisguisePage >= totalPages) currentDisguisePage = 0;

  if (pageLabelEl) {
    pageLabelEl.textContent = `${currentDisguisePage + 1} / ${totalPages}`;
  }
  if (nameEl) {
    nameEl.textContent = selectedDisguiseProp ? selectedDisguiseProp.name : '—';
  }
  const hintEl = document.getElementById('propHotbarHint');
  if (hintEl) {
    hintEl.textContent = 'Tab: Select | Right-Click: Disguise | R: Normal Skin';
  }

  const boxes = container.querySelectorAll('.prop-hotbar-box');
  const startIndex = currentDisguisePage * PROPS_PER_PAGE;

  boxes.forEach((box, i) => {
    const propIndex = startIndex + i;
    const prop = currentDisguiseProps[propIndex];
    const img = box.querySelector('img');
    const slotIdx = box.querySelector('.slot-index');

    if (prop) {
      box.classList.remove('empty');
      if (slotIdx) slotIdx.textContent = (i + 1);
      box.title = prop.name;
      const isSelected = (propIndex === selectedDisguisePropIndex);
      box.classList.toggle('selected', isSelected);

      if (prop.modelPath) {
        box.dataset.currentPath = prop.modelPath;
        const cached = propThumbnailCache.get(prop.modelPath);
        if (cached && img) {
          img.src = cached;
          img.style.display = 'block';
        } else {
          if (img) img.style.display = 'none';
          generatePropThumbnail(prop.modelPath).then((url) => {
            if (box.dataset.currentPath === prop.modelPath && img && url) {
              img.src = url;
              img.style.display = 'block';
            }
          });
        }
      } else if (img) {
        img.style.display = 'none';
      }
    } else {
      box.classList.add('empty');
      box.classList.remove('selected');
      box.removeAttribute('title');
      box.dataset.currentPath = '';
      if (slotIdx) slotIdx.textContent = '';
      if (img) {
        img.style.display = 'none';
        img.removeAttribute('src');
      }
    }
  });
}

function initPropHotbar() {
  const container = document.getElementById('propHotbarContainer');
  if (!container) return;
  let hintEl = document.getElementById('propHotbarHint');
  if (!hintEl) {
    const header = document.getElementById('propHotbarHeader');
    hintEl = document.createElement('div');
    hintEl.id = 'propHotbarHint';
    hintEl.className = 'hotbar-control-hint';
    hintEl.textContent = 'Tab: Select | Right-Click: Disguise | R: Normal Skin';
    if (header) {
      const pageLabel = document.getElementById('propHotbarPageLabel');
      if (pageLabel) {
        header.insertBefore(hintEl, pageLabel);
      } else {
        header.appendChild(hintEl);
      }
    } else {
      const boxes = document.getElementById('propHotbarBoxes');
      if (boxes) container.insertBefore(hintEl, boxes);
      else container.appendChild(hintEl);
    }
  } else {
    hintEl.textContent = 'Tab: Select | Right-Click: Disguise | R: Normal Skin';
  }
  const boxes = container.querySelectorAll('.prop-hotbar-box');
  boxes.forEach((box, i) => {
    box.addEventListener('click', () => {
      const targetIndex = currentDisguisePage * PROPS_PER_PAGE + i;
      if (currentDisguiseProps && targetIndex < currentDisguiseProps.length) {
        selectPropByIndex(targetIndex);
      }
    });
  });
}

function updateWeaponHud() {
  if (!weaponHud) return;
  const isHunter = myRole === 'hunter';
  const isProp = myRole === 'prop';
  const visible = hasJoined && amAlive && matchState === 'playing';
  weaponHud.classList.toggle('hidden', !visible);
  if (!visible) return;

  const role = isProp ? 'prop' : 'hunter';
  const roleLoadout = (myEquippedLoadout && myEquippedLoadout[role]) || DEFAULT_EQUIPPED_LOADOUT[role];
  const activeWeaponId = (equippedWeapon === 'secondary') ? roleLoadout.secondary : roleLoadout.primary;
  const activeItem = STORE_CATALOG[activeWeaponId] || WEAPON_REGISTRY.find(w => w.id === activeWeaponId);
  const activeWeaponName = activeItem ? getItemDisplayName(activeItem) : (activeWeaponId || '—');

  if (weaponHudName) weaponHudName.textContent = activeWeaponName;
  if (weaponHudAmmo) {
    weaponHudAmmo.classList.toggle('hidden', !isHunter);
    if (isHunter) {
      const weapon = WEAPONS[equippedWeapon] || WEAPONS.primary;
      const currentAmmo = ammo[equippedWeapon] !== undefined ? ammo[equippedWeapon] : weapon.ammo;
      weaponHudAmmo.textContent = `${currentAmmo} / ${weapon.ammo}`;
      weaponHudAmmo.classList.toggle('ammo-low', currentAmmo <= 0);
    }
  }
  if (weaponHudReload) weaponHudReload.classList.toggle('hidden', !(isHunter && isReloading));
  if (weaponHudKnife) {
    const slotLabel = equippedWeapon === 'secondary' ? '[2] Secondary' : '[1] Primary';
    if (isHunter) {
      const meleeId = (myEquippedLoadout && myEquippedLoadout.prop && myEquippedLoadout.prop.primary) || 'fieldBlade';
      const meleeItem = STORE_CATALOG[meleeId];
      weaponHudKnife.textContent = `${slotLabel} · Melee: ${meleeItem ? getItemDisplayName(meleeItem) : 'Blade'}`;
    } else {
      weaponHudKnife.textContent = `${slotLabel} · LMB attack (undisguised)`;
    }
  }
}

function resetCombatState() {
  isCrouching = false; crouchAmount = 0; cancelHeal(); isReloading = false; reloadEndsAt = 0;
  equippedWeapon = 'primary'; ammo.primary = WEAPONS.primary.ammo; ammo.secondary = WEAPONS.secondary.ammo;
  lastShotTimeByWeapon.primary = 0; lastShotTimeByWeapon.secondary = 0;
  myIsHealing = false; myIsPropHealing = false; myIsPassiveHealing = false;
  myHealCooldownRemaining = 0; healInterruptedUntil = 0;
  if (hudHealthBar) hudHealthBar.classList.remove('healing-pulse');
  if (hunterRegenIcon) hunterRegenIcon.classList.add('hidden');
  if (propHealIndicator) propHealIndicator.classList.add('hidden');
  updateWeaponHud();
  updateLocalFirstPersonWeaponModel();
  updateDisguiseHotbarVisibility();
}

function tryToggleDisguise() {
  if (!socket || !hasJoined || matchState !== 'playing' || myRole !== 'prop' || !amAlive) return;
  if (isDisguised) { socket.emit('disguise', null); return; }
  const nearestProp = props.find((prop) => {
    const distance = Math.hypot(localX - (prop.x + prop.width / 2), localZ - (prop.y + prop.height / 2));
    return distance <= DISGUISE_RADIUS;
  });
  if (nearestProp) socket.emit('disguise', nearestProp.id);
}

function updateMovement() {
  if (!amAlive || !hasJoined || !players[myId]) return;
  let moveForward = 0, moveRight = 0;
  if (keys.w) moveForward += 1; if (keys.s) moveForward -= 1;
  if (keys.d) moveRight += 1; if (keys.a) moveRight -= 1;
  if (moveForward === 0 && moveRight === 0) return;

  const len = Math.hypot(moveRight, moveForward);
  if (len > 1) { moveRight /= len; moveForward /= len; }

  camera.getWorldDirection(tmpForward); tmpForward.y = 0;
  const fLen = Math.hypot(tmpForward.x, tmpForward.z);
  if (fLen < 0.001) {
    tmpForward.set(0, 0, -1); tmpForward.applyQuaternion(camera.quaternion); tmpForward.y = 0;
    const fLen2 = Math.hypot(tmpForward.x, tmpForward.z);
    if (fLen2 < 0.001) return;
    tmpForward.x /= fLen2; tmpForward.z /= fLen2;
  } else { tmpForward.x /= fLen; tmpForward.z /= fLen; }

  tmpRight.set(-tmpForward.z, 0, tmpForward.x);
  const moveSpeed = isCrouching ? MOVE_SPEED * 0.5 : MOVE_SPEED;
  const dx = (tmpRight.x * moveRight + tmpForward.x * moveForward) * moveSpeed;
  const dz = (tmpRight.z * moveRight + tmpForward.z * moveForward) * moveSpeed;
  const constrained = constrainPosition(camera.position.x + dx, camera.position.z + dz, PLAYER_RADIUS);
  camera.position.x = constrained.x; camera.position.z = constrained.z;
  localX = constrained.x; localZ = constrained.z;
}

function updateVerticalPhysics(dt) {
  if (!camera || !hasJoined || !amAlive || !players[myId]) return;
  updateFloorHeight(dt);
  updatePropEyeHeight(dt);
  if (keys.space && isGrounded) { velocityY = JUMP_VELOCITY; isGrounded = false; }
  velocityY -= GRAVITY * dt; jumpOffset += velocityY * dt;
  if (jumpOffset <= 0) { jumpOffset = 0; velocityY = 0; isGrounded = true; }
  camera.position.y = smoothedFloorHeight + getCurrentEyeHeight() + jumpOffset;

  // Track air state and play landing sound cleanly on impact
	if (!isGrounded) {
		wasInAir = true;
	} else if (isGrounded && wasInAir) {
		wasInAir = false;
	if (landingAudioReady && landingSound) {
		if (landingSound.isPlaying) {
			landingSound.stop();
		}
		try {
		// Play immediately on ground contact without mid-air prediction pop
			landingSound.play();
			} catch (e) {}
		}
	}
}

function updateFootsteps(dt) {
  if (!hasJoined || !amAlive) return;

  const isMoving = keys.w || keys.a || keys.s || keys.d;

  if (isMoving && isGrounded) {
    footstepTimer += dt;
    if (footstepTimer >= FOOTSTEP_INTERVAL) {
      footstepTimer = 0;

      // Stop any currently playing footsteps first
      if (footstepSound && footstepSound.isPlaying) footstepSound.stop();
      if (concreteFootstepSound && concreteFootstepSound.isPlaying) concreteFootstepSound.stop();

      try {
        if (isOnConcretePath && concreteAudioReady) {
          concreteFootstepSound.play();
        } else if (footstepAudioReady) {
          footstepSound.play();
        }
      } catch (e) {}
    }
  } else {
    footstepTimer = FOOTSTEP_INTERVAL;
    if (footstepSound && footstepSound.isPlaying) footstepSound.stop();
    if (concreteFootstepSound && concreteFootstepSound.isPlaying) concreteFootstepSound.stop();
  }
}

function sampleFloorHeight(x, z) {
  if (!mapGroup || mapGroup.children.length === 0) return 0;
  rayOrigin.set(x, RAY_START_HEIGHT, z);
  terrainRaycaster.set(rayOrigin, DOWN_VECTOR);
  terrainRaycaster.far = RAY_MAX_DISTANCE;
  const hits = terrainRaycaster.intersectObjects(mapGroup.children, true);

  // --- Surface detection (surface-aware footsteps) ---
  // Read-only: inspects the same first valid hit the floor logic below uses,
  // so the raycast result, floor height, and step-up behaviour are unchanged.
  let groundHit = null;
  for (const hit of hits) {
    if (hit.object && hit.object.visible === false) continue;
    if (hit.object && hit.object.userData && hit.object.userData.type === 'glass') continue;
    groundHit = hit;
    break;
  }
  if (groundHit && groundHit.object && groundHit.object.name &&
      groundHit.object.name.toLowerCase().includes('path_straight')) {
    isOnConcretePath = true;
  } else {
    isOnConcretePath = false;
  }

  for (const hit of hits) {
    if (hit.object && hit.object.visible === false) continue;
    if (hit.object && hit.object.userData && hit.object.userData.type === 'glass') continue;
    return hit.point.y;
  }
  return 0;
}

function updateFloorHeight(dt) {
  currentFloorHeight = sampleFloorHeight(camera.position.x, camera.position.z);
  let target = currentFloorHeight;
  if (isGrounded && target - smoothedFloorHeight > MAX_STEP_UP) target = smoothedFloorHeight;
  const teleported = lastFloorSampleX === null || Math.hypot(camera.position.x - lastFloorSampleX, camera.position.z - lastFloorSampleZ) > 100;
  if (teleported) { smoothedFloorHeight = target; } 
  else {
    const lerpFactor = 1 - Math.exp(-FLOOR_LERP_SPEED * dt);
    smoothedFloorHeight = THREE.MathUtils.lerp(smoothedFloorHeight, target, lerpFactor);
    if (Math.abs(smoothedFloorHeight - target) < 0.001) smoothedFloorHeight = target;
  }
  lastFloorSampleX = camera.position.x; lastFloorSampleZ = camera.position.z;
}

function updateCrouch(dt) {
  const target = isCrouching ? 1 : 0;
  const lerpFactor = 1 - Math.exp(-CROUCH_LERP_SPEED * dt);
  crouchAmount = THREE.MathUtils.lerp(crouchAmount, target, lerpFactor);
  if (Math.abs(crouchAmount - target) < 0.0005) crouchAmount = target;
}

export function updatePropEyeHeight(dt) {
  const target = (myRole === 'prop' && isDisguised) ? propTargetEyeHeight : STANDING_EYE_HEIGHT;
  const lerpFactor = 1 - Math.exp(-8.0 * dt);
  currentPropEyeHeight = THREE.MathUtils.lerp(currentPropEyeHeight, target, lerpFactor);
  if (Math.abs(currentPropEyeHeight - target) < 0.001) {
    currentPropEyeHeight = target;
  }
}
window.updatePropEyeHeight = updatePropEyeHeight;

function getCurrentEyeHeight() {
  const baseEyeHeight = currentPropEyeHeight;
  const crouchEye = baseEyeHeight * 0.5;
  return baseEyeHeight - (baseEyeHeight - crouchEye) * crouchAmount;
}

function updateAimDownSights(dt) {
  if (!camera) return;
  const canAds = myRole === 'hunter' && hasJoined && amAlive && controls && controls.isLocked;
  const baseFov = DEFAULT_FOV || 75;
  const targetFov = (isAiming && canAds) ? ADS_FOV : baseFov;
  if (Math.abs(camera.fov - targetFov) < 0.01) {
    if (camera.fov !== targetFov) { camera.fov = targetFov; camera.updateProjectionMatrix(); }
    return;
  }
  camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, 1 - Math.exp(-ADS_LERP_SPEED * dt));
  camera.updateProjectionMatrix();
}

let lastSentYaw = null;
function emitMoveIfChanged() {
  if (!socket || !hasJoined || !amAlive || !players[myId]) return;
  const px = camera.position.x, py = camera.position.y, pz = camera.position.z;
  const _dir = new THREE.Vector3();
  camera.getWorldDirection(_dir);
  const yaw = Math.atan2(_dir.x, _dir.z);
  const isMoving = keys.w || keys.a || keys.s || keys.d;
  let yawDiff = Math.abs(yaw - (lastSentYaw !== null ? lastSentYaw : yaw));
  while (yawDiff > Math.PI) yawDiff = Math.abs(yawDiff - Math.PI * 2);
  const yawChanged = lastSentYaw === null || yawDiff > 0.005;
  if (lastSentX === null ||
      Math.abs(px - lastSentX) > 0.001 ||
      Math.abs(py - lastSentY) > 0.001 ||
      Math.abs(pz - lastSentZ) > 0.001 ||
      yawChanged) {
    const groundY = (typeof smoothedFloorHeight === 'number') ? (smoothedFloorHeight + jumpOffset) : Math.max(0, py - getCurrentEyeHeight());
    socket.emit('playerMove', { x: px, y: py, z: pz, groundY: groundY, rotation: yaw, yaw: yaw, isMoving: isMoving });
    lastSentX = px; lastSentY = py; lastSentZ = pz; lastSentYaw = yaw;
  }
}

function updateDamageFlash() {
  const effectiveAlpha = Math.max(damageFlashAlpha, meleeHitFlashAlpha * 0.85);
  const isMelee = meleeHitFlashAlpha > damageFlashAlpha;
  if (effectiveAlpha <= 0.01) {
    if (damageFlashEl) damageFlashEl.style.background = 'rgba(255,40,30,0)';
    damageFlashAlpha = 0; return;
  }
  if (damageFlashEl) {
    if (isMelee) { damageFlashEl.style.background = `rgba(255, 40, 30, ${effectiveAlpha * 0.5})`; damageFlashEl.style.boxShadow = `inset 0 0 60px rgba(255,255,255,${effectiveAlpha * 0.25})`; }
    else { damageFlashEl.style.background = `rgba(255,40,30,${effectiveAlpha})`; damageFlashEl.style.boxShadow = 'none'; }
  }
  if (damageFlashAlpha > 0) { damageFlashAlpha -= 0.025; if (damageFlashAlpha < 0) damageFlashAlpha = 0; }
}

let disguiseNotifyEl = null;
function ensureDisguiseNotifyEl() {
  if (disguiseNotifyEl) return disguiseNotifyEl;
  disguiseNotifyEl = document.createElement('div');
  disguiseNotifyEl.style.position = 'fixed'; disguiseNotifyEl.style.top = '38%'; disguiseNotifyEl.style.left = '50%';
  disguiseNotifyEl.style.transform = 'translate(-50%, -50%)'; disguiseNotifyEl.style.background = 'rgba(200,30,20,0.92)';
  disguiseNotifyEl.style.color = 'white'; disguiseNotifyEl.style.padding = '10px 18px';
  disguiseNotifyEl.style.borderRadius = '8px'; disguiseNotifyEl.style.font = 'bold 15px monospace';
  disguiseNotifyEl.style.border = '2px solid rgba(255,100,80,0.95)'; disguiseNotifyEl.style.zIndex = '8';
  disguiseNotifyEl.style.pointerEvents = 'none'; disguiseNotifyEl.style.display = 'none';
  disguiseNotifyEl.textContent = '⚠ DISGUISE BROKEN — RUN!';
  document.body.appendChild(disguiseNotifyEl); return disguiseNotifyEl;
}

function updateDisguiseNotification() {
  if (!disguiseBreakNotification) { if (disguiseNotifyEl) disguiseNotifyEl.style.display = 'none'; return; }
  const el = ensureDisguiseNotifyEl();
  const elapsed = performance.now() - disguiseBreakNotification;
  const duration = 2500;
  if (elapsed > duration) { disguiseBreakNotification = 0; el.style.display = 'none'; return; }
  const alpha = elapsed < 300 ? elapsed / 300 : elapsed > duration - 500 ? (duration - elapsed) / 500 : 1;
  el.style.opacity = alpha.toString(); el.style.display = 'block';
}

let meleeHitFlashAlpha = 0;
let meleeSlashEl = null;
let meleeSlashUntil = 0;
let meleeSwingUntil = 0;

function ensureMeleeSlashEl() {
  if (meleeSlashEl) return meleeSlashEl;
  meleeSlashEl = document.createElement('div'); meleeSlashEl.id = 'meleeSlashIndicator';
  meleeSlashEl.style.position = 'fixed'; meleeSlashEl.style.top = '45%'; meleeSlashEl.style.left = '50%';
  meleeSlashEl.style.transform = 'translate(-50%, -50%) scale(0.8)'; meleeSlashEl.style.color = '#ff3b30';
  meleeSlashEl.style.font = 'bold 42px monospace'; meleeSlashEl.style.textShadow = '0 2px 12px rgba(0,0,0,0.9), 0 0 24px rgba(255,59,48,0.7)';
  meleeSlashEl.style.zIndex = '9'; meleeSlashEl.style.pointerEvents = 'none'; meleeSlashEl.style.display = 'none';
  meleeSlashEl.style.opacity = '0'; meleeSlashEl.style.transition = 'opacity 0.08s, transform 0.08s';
  meleeSlashEl.textContent = '⚔ HIT!';
  document.body.appendChild(meleeSlashEl); return meleeSlashEl;
}

function triggerMeleeHitIndicator() {
  meleeHitFlashAlpha = 1.0; const el = ensureMeleeSlashEl();
  el.textContent = '⚔ HIT!'; el.style.display = 'block'; el.style.opacity = '1'; el.style.transform = 'translate(-50%, -50%) scale(1.15)';
  meleeSlashUntil = performance.now() + 320;
  requestAnimationFrame(() => { el.style.transform = 'translate(-50%, -50%) scale(1.0)'; });
}

function triggerMeleeSwingFeedback() {
  const el = ensureMeleeSlashEl();
  if (performance.now() < meleeSlashUntil) return;
  el.textContent = '⚔'; el.style.display = 'block'; el.style.opacity = '0.55'; el.style.transform = 'translate(-50%, -50%) scale(0.95)';
  el.style.color = '#ffffff'; meleeSwingUntil = performance.now() + 120;
  setTimeout(() => {
    if (performance.now() >= meleeSwingUntil && performance.now() >= meleeSlashUntil) {
      el.style.opacity = '0';
      setTimeout(() => { if (performance.now() >= meleeSlashUntil) el.style.display = 'none'; }, 120);
    }
  }, 110);
}

function updateMeleeIndicator() {
  if (meleeSlashUntil && performance.now() > meleeSlashUntil) {
    const el = ensureMeleeSlashEl();
    el.style.opacity = '0'; el.style.transform = 'translate(-50%, -50%) scale(0.9)'; meleeSlashUntil = 0;
    setTimeout(() => { if (!meleeSlashUntil) el.style.display = 'none'; }, 180);
  }
  if (meleeSwingUntil && performance.now() > meleeSwingUntil && !meleeSlashUntil) {
    const el = ensureMeleeSlashEl(); el.style.opacity = '0';
    setTimeout(() => { if (!meleeSlashUntil) el.style.display = 'none'; }, 120);
    meleeSwingUntil = 0;
  }
  if (meleeHitFlashAlpha > 0) { meleeHitFlashAlpha -= 0.09; if (meleeHitFlashAlpha < 0) meleeHitFlashAlpha = 0; }
}

function drawMinimap() {
  if (!minimapCtx || !minimapCanvas) return;
  const ctx = minimapCtx; const W = minimapCanvas.width; const H = minimapCanvas.height;
  const cx = W / 2; const cy = H / 2; const radius = Math.min(cx, cy); const scale = radius / MINIMAP_RANGE;
  const px = localX; const pz = localZ;
  const toX = (wx) => cx + (wx - px) * scale; const toY = (wz) => cy + (wz - pz) * scale;

  ctx.clearRect(0, 0, W, H);
  ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.closePath(); ctx.clip();
  ctx.fillStyle = '#0b0f0c'; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(120, 200, 140, 0.10)'; ctx.lineWidth = 1;
  for (let r = radius / 3; r < radius; r += radius / 3) { ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke(); }
  ctx.strokeStyle = 'rgba(120, 160, 120, 0.7)'; ctx.lineWidth = 2; ctx.strokeRect(toX(0), toY(0), worldWidth * scale, worldHeight * scale);

  for (const obj of map) {
    ctx.fillStyle = obj.type === 'glass' ? 'rgba(126, 200, 240, 0.55)' : 'rgba(140, 140, 140, 0.85)';
    ctx.fillRect(toX(obj.x), toY(obj.y), obj.width * scale, obj.height * scale);
  }

  for (const id in radarContacts) {
    if (id === myId) continue;
    const c = radarContacts[id];
    if (!c || typeof c.x !== 'number' || typeof c.y !== 'number') continue;
    const dotX = toX(c.x); const dotY = toY(c.y);
    ctx.beginPath(); ctx.arc(dotX, dotY, 3, 0, Math.PI * 2);
    ctx.fillStyle = c.role === 'hunter' ? '#e74c3c' : '#f1c40f'; ctx.fill();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)'; ctx.lineWidth = 1; ctx.stroke();
  }
  ctx.restore();

  ctx.beginPath(); ctx.arc(cx, cy, radius - 1, 0, Math.PI * 2); ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)'; ctx.lineWidth = 2; ctx.stroke();

  let heading = 0;
  if (camera) {
    camera.getWorldDirection(tmpMinimapDir);
    const fx = tmpMinimapDir.x; const fz = tmpMinimapDir.z;
    if (Math.hypot(fx, fz) > 1e-6) heading = Math.atan2(fx, -fz);
  }

  ctx.save(); ctx.translate(cx, cy); ctx.rotate(heading);
  const fov = Math.PI / 3; const wedgeLen = radius * 0.6;
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, wedgeLen, -Math.PI / 2 - fov / 2, -Math.PI / 2 + fov / 2); ctx.closePath();
  const wedgeGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, wedgeLen);
  wedgeGrad.addColorStop(0, 'rgba(46, 204, 113, 0.35)'); wedgeGrad.addColorStop(1, 'rgba(46, 204, 113, 0)');
  ctx.fillStyle = wedgeGrad; ctx.fill();
  ctx.beginPath(); ctx.moveTo(0, -8); ctx.lineTo(-5, 6); ctx.lineTo(0, 3); ctx.lineTo(5, 6); ctx.closePath();
  ctx.fillStyle = '#2ecc71'; ctx.strokeStyle = '#04150b'; ctx.lineWidth = 1; ctx.fill(); ctx.stroke();
  ctx.restore();
}

function randomizeFountainVelocity(velocities, i) {
  const angle = Math.random() * Math.PI * 2;
  const outwardSpeed = 5 + Math.random() * 15;
  velocities[i] = { x: Math.cos(angle) * outwardSpeed, y: 30 + Math.random() * 18, z: Math.sin(angle) * outwardSpeed };
}

function configureFountainSound(sound, buffer) {
  sound.setBuffer(buffer);
  sound.setLoop(true);
  sound.setVolume(0.8);
  sound.setRefDistance(80);
  sound.setMaxDistance(400);
  sound.setDistanceModel('linear');
  sound.setRolloffFactor(1);
}

function createFountain(worldPos, name) {
  const position = worldPos.clone();
  const spawn = new THREE.Vector3(position.x, position.y + FOUNTAIN_SPAWN_OFFSET_Y, position.z);

  // --- Particle system, emitting slightly above the fountain ---
  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array(FOUNTAIN_PARTICLE_COUNT * 3);
  const velocities = [];
  for (let i = 0; i < FOUNTAIN_PARTICLE_COUNT; i++) {
    positions[i * 3 + 0] = spawn.x;
    positions[i * 3 + 1] = spawn.y;
    positions[i * 3 + 2] = spawn.z;
    randomizeFountainVelocity(velocities, i);
  }
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

  const material = new THREE.PointsMaterial({
    color: 0x44aaff,
    size: 2.5,
    transparent: true,
    opacity: 0.8,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  });

  const particles = new THREE.Points(geometry, material);
  particles.frustumCulled = false;
  scene.add(particles);

  // --- PositionalAudio anchored right at the fountain's position ---
  const anchor = new THREE.Object3D();
  anchor.position.set(position.x, position.y, position.z);
  let sound = null;
  if (audioListener) {
    sound = new THREE.PositionalAudio(audioListener);
    if (fountainAudioBuffer) configureFountainSound(sound, fountainAudioBuffer);
    anchor.add(sound);
  }
  scene.add(anchor);

  const fountain = {
    name: name || 'fountain',
    position,
    spawn,
    basinY: position.y + FOUNTAIN_BASIN_OFFSET_Y,
    geometry,
    particles,
    velocities,
    anchor,
    sound
  };
  fountains.push(fountain);
  return fountain;
}

function updateFountain(dt) {
  for (const fountain of fountains) {
    const positions = fountain.geometry.attributes.position.array;
    const velocities = fountain.velocities;
    const spawn = fountain.spawn;
    for (let i = 0; i < velocities.length; i++) {
      const v = velocities[i]; const o = i * 3;
      v.y -= FOUNTAIN_GRAVITY * dt;
      positions[o + 0] += v.x * dt; positions[o + 1] += v.y * dt; positions[o + 2] += v.z * dt;
      if (positions[o + 1] < fountain.basinY) {
        positions[o + 0] = spawn.x; positions[o + 1] = spawn.y; positions[o + 2] = spawn.z;
        randomizeFountainVelocity(velocities, i);
      }
    }
    fountain.geometry.attributes.position.needsUpdate = true;
  }
}

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(frameClock.getDelta(), MAX_FRAME_DT);

  Object.values(npcMixers).forEach(mixer => mixer.update(dt));
  updateNpcVisuals(dt);
  updatePlayerAnimations(dt);
  updatePlayerMeshes();

  for (const mesh of Object.values(lootMeshes)) {
    mesh.rotation.y += 3 * dt;
    mesh.position.y = 12 + Math.sin(performance.now() * 0.005) * 3;
  }

  if (hasJoined) {
    if (!hostSettingsOpen) {
      updateMovement();
      updateVerticalPhysics(dt);
      updateFootsteps(dt); // <--- Add this call here safely
      emitMoveIfChanged();
    }
  }

  updateLobbyComputerInteraction();
  updateLobbyTreeHandModel(dt);
  updateLobbyFireFlames(dt);
  updateLobbyRisingHands(dt);

  updateAimDownSights(dt); updateFirstPersonWeapon(dt); updateCrouch(dt); updateHealProgress(); updateReload();
  updateDamageFlash(); updateDisguiseNotification(); updateMeleeIndicator(); updateTracers();
  updateDayNightCycle(dt); updateFountain(dt);
  updateDisguiseHotbarVisibility();

  if (renderer && scene && camera) renderer.render(scene, camera);
  if (hasJoined && amAlive) drawMinimap();
}

async function start() {
  try {
    initThree();
    if (loadingOverlay) loadingOverlay.textContent = 'Loading world assets…';
    crateTemplate = await loadCrateModel();
    if (loadingOverlay) loadingOverlay.textContent = 'Loading creatures…';
    ghoulTemplate = await loadGhoulModel();

    attachPointerLockClick();
    hideLoadingOverlay();
    showMainMenuRoot();

    // Connect to current origin if served via HTTP/HTTPS, or fallback to cloud server
    const socketUrl = (typeof window !== 'undefined' && window.location && window.location.protocol && window.location.protocol.startsWith('http'))
      ? window.location.origin
      : 'https://ghosttown-prophunt.onrender.com';
    // eslint-disable-next-line no-undef
    const savedAuth = getSavedAuth();
    if (savedAuth && savedAuth.username && savedAuth.sessionToken) {
      isAuthPending = true;
      myUsername = savedAuth.username;
      myDisplayName = savedAuth.username;
    } else {
      isAuthPending = false;
    }

    socket = io(socketUrl, {
      auth: (savedAuth && savedAuth.username && savedAuth.sessionToken) ? {
        username: savedAuth.username,
        sessionToken: savedAuth.sessionToken
      } : {}
    });
    attachSocketListeners();
    initStarterSelection();
    initPropHotbar();
    updateAccountLabel();

    if (!savedAuth || !savedAuth.username || !savedAuth.sessionToken) {
      resetGuestDefaults();
      openAuthMenu();
      socket.emit('requestWallet', persistentPlayerId);
    }

    animate();
  } catch (err) {
    showLoadingError(err);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start);
} else {
  start();
}