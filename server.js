require('dotenv').config();
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const { MongoClient } = require('mongodb');

// Group 5 — Persistent Database Storage
const MONGO_URI = process.env.MONGODB_URI;
let dbPlayers;

const app = express();
app.use(express.json());
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

const PORT = process.env.PORT || 3000;

app.use('/public/Skins/Players', express.static(path.join(__dirname, 'public', 'Skins', 'Players')));
app.use('/Skins/Players', express.static(path.join(__dirname, 'public', 'Skins', 'Players')));
app.use('/Skins/Weapons', express.static(path.join(__dirname, 'public', 'Skins', 'Weapons')));
app.use('/public/Skins/Weapons', express.static(path.join(__dirname, 'public', 'Skins', 'Weapons')));
app.use('/store/weapons', express.static(path.join(__dirname, 'public', 'store', 'weapons')));
app.use('/public/store/weapons', express.static(path.join(__dirname, 'public', 'store', 'weapons')));
app.use(express.static(path.join(__dirname, 'public', 'Skins', 'Players')));
app.use(express.static(path.join(__dirname)));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/store-weapons', (req, res) => {
  const list = Object.values(STORE_ITEMS).filter(it => it && it.type !== 'skin' && !it.legacy);
  res.json(list);
});

app.post('/api/auth/token', async (req, res) => {
  if (!dbPlayers) return res.status(503).json({ ok: false, message: 'Database unavailable' });
  const { username, sessionToken } = req.body || {};
  if (!username || !sessionToken || typeof sessionToken !== 'string' || sessionToken.length < 16) {
    return res.status(400).json({ ok: false, message: 'Invalid credentials' });
  }
  try {
    const account = await dbPlayers.findOne({
      username: { $regex: new RegExp('^' + String(username).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') },
      sessionToken: String(sessionToken).trim()
    });
    if (!account) return res.status(401).json({ ok: false, message: 'Invalid or expired session token' });
    const walletData = parseWalletDoc(account);
    const sanitizedProp = sanitizePropEquippedLoadout(account.equippedLoadout, account.loadout);
    // Backward compatibility and loadout sanitization: save updated loadout to MongoDB
    if (dbPlayers && (sanitizedProp || !account.equippedLoadout || !account.equippedLoadout.hunter || !account.equippedLoadout.prop)) {
      await dbPlayers.updateOne({ _id: account._id }, {
        $set: {
          equippedLoadout: walletData.equippedLoadout,
          'loadout.primaryKnife': walletData.loadout.primaryKnife,
          'loadout.secondaryKnife': walletData.loadout.secondaryKnife
        }
      }).catch(() => {});
    }
    return res.json({
      ok: true,
      username: account.username,
      sessionToken: account.sessionToken,
      playerId: account._id,
      isRegistered: true,
      displayName: account.username,
      coins: walletData.coins,
      inventory: walletData.inventory,
      ownedSkins: walletData.ownedSkins,
      ownedWeapons: walletData.ownedWeapons,
      loadout: walletData.loadout,
      equippedLoadout: walletData.equippedLoadout,
      equippedSkin: walletData.equippedSkin,
      gender: account.gender || walletData.gender || null,
      genderLocked: !!account.genderLocked
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: 'Authentication error' });
  }
});

app.post('/api/loadout/equip', async (req, res) => {
  if (!dbPlayers) return res.status(503).json({ ok: false, message: 'Database unavailable' });
  const { username, sessionToken, role, slot, weaponId } = req.body || {};
  if (!username || !sessionToken) return res.status(401).json({ ok: false, message: 'Authentication required' });
  const cleanRole = typeof role === 'string' ? role.toLowerCase().trim() : '';
  const cleanSlot = typeof slot === 'string' ? slot.toLowerCase().trim() : '';
  if (cleanRole !== 'hunter' && cleanRole !== 'prop') return res.status(400).json({ ok: false, message: 'Invalid role' });
  if (cleanSlot !== 'primary' && cleanSlot !== 'secondary') return res.status(400).json({ ok: false, message: 'Invalid slot' });

  try {
    const account = await dbPlayers.findOne({
      username: { $regex: new RegExp('^' + String(username).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') },
      sessionToken: String(sessionToken).trim()
    });
    if (!account) return res.status(401).json({ ok: false, message: 'Invalid or expired session token' });

    const cleanId = cleanItemId(weaponId) || weaponId;
    const item = findStoreItem(weaponId) || findStoreItem(cleanId) || itemForId(cleanId) || itemForId(weaponId);
    if (!item || item.type === 'skin') return res.status(400).json({ ok: false, message: 'Invalid weapon' });

    const isLegendary = isLegendaryWeapon(item) || isLegendaryWeapon(cleanId) || isLegendaryWeapon(weaponId);
    if (isLegendary) {
      if (cleanRole === 'prop') {
        return res.status(400).json({ ok: false, message: 'Legendary weapons can only be equipped as Hunter weapons.' });
      }
      // Allowed normally when cleanRole === 'hunter' (primary or secondary)
    } else {
      if (cleanRole === 'hunter' && (item.type === 'propWeapon' || item.slot === 'primaryKnife' || item.slot === 'secondaryKnife')) {
        return res.status(400).json({ ok: false, message: 'Weapon is not suitable for Hunter role' });
      }
      if (cleanRole === 'prop' && (item.type === 'hunterWeapon' || item.slot === 'primaryGun' || item.slot === 'secondaryGun')) {
        return res.status(400).json({ ok: false, message: 'Weapon is not suitable for Prop role' });
      }
    }

    const walletData = parseWalletDoc(account);
    const isOwned = checkWeaponOwnership(walletData, item, account);
    if (!isOwned) return res.status(403).json({ ok: false, message: 'Weapon not owned' });

    const legacySlot = cleanRole === 'hunter'
      ? (cleanSlot === 'secondary' ? 'secondaryGun' : 'primaryGun')
      : (cleanSlot === 'secondary' ? 'secondaryKnife' : 'primaryKnife');

    const update = {
      [`equippedLoadout.${cleanRole}.${cleanSlot}`]: item.id,
      [`loadout.${legacySlot}`]: item.id
    };
    await dbPlayers.updateOne({ _id: account._id }, { $set: update, $addToSet: { inventory: item.id, ownedWeapons: item.id } });
    const fresh = parseWalletDoc(await dbPlayers.findOne({ _id: account._id }));
    return res.json({
      ok: true,
      role: cleanRole,
      slot: cleanSlot,
      weaponId: item.id,
      equippedLoadout: fresh.equippedLoadout,
      loadout: fresh.loadout
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: 'Error equipping loadout weapon' });
  }
});

app.post('/api/auth/logout', async (req, res) => {
  if (!dbPlayers) return res.json({ ok: true });
  const { username, sessionToken } = req.body || {};
  try {
    if (sessionToken) {
      await dbPlayers.updateOne({ sessionToken: String(sessionToken).trim() }, { $unset: { sessionToken: "" } });
    } else if (username) {
      await dbPlayers.updateOne(
        { username: { $regex: new RegExp('^' + String(username).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') } },
        { $unset: { sessionToken: "" } }
      );
    }
  } catch (e) {}
  return res.json({ ok: true });
});

const WORLD_WIDTH = 9000;
const WORLD_HEIGHT = 9000;
const MAP_SCALE = 2.25;

const DISGUISE_RADIUS = 50;
const PLAYER_RADIUS = 15;
const PLAYER_EYE_LEVEL = 12;
const MAX_PLAYER_HEIGHT = 400;

// Phase 1 — Hitscan "Teleport" Shooting System.
// Bullets are no longer simulated as travelling projectiles. The moment a
// shot arrives, the server marches an invisible ray along the aim vector in
// HITSCAN_STEP increments and resolves the first thing it touches on that
// exact same packet. BULLET_RADIUS is kept as the player-hitbox padding.
const HITSCAN_STEP = 4;              // world units advanced per ray-march step
const HITSCAN_RANGE_BULLET = 6000;   // max travel distance for a fired round
const HITSCAN_RANGE_KNIFE = 1200;    // thrown knives give up sooner
const MUZZLE_FORWARD_OFFSET = 10;    // ray origin pushed just ahead of the barrel
const HITSCAN_MIN_Y = -10;           // below this the round escapes under the map
const HITSCAN_MAX_Y = 200;           // above this it has flown over every rooftop
const GHOUL_HITBOX_RADIUS = 25;      // large cylinder hitbox around the 12x skeleton ghoul
const GHOUL_HITBOX_HEIGHT = 45;      // measured upward from its feet
const KNIFE_DAMAGE = 50;
const BULLET_RADIUS = 8;
const WALL_HEIGHT = 40;
const GLASS_HEIGHT = 40;
const PROP_HEIGHT = 16;
const TICK_RATE = 33;

const HUNTER_KILL_SCORE = 100;
const PROP_SURVIVAL_SCORE = 10;
const PROP_SURVIVAL_INTERVAL = 10000;
const HUNTER_KILL_COINS = 50;
const PROP_SURVIVAL_COINS = 10;

// Phase 3 — The Persistent Loadout System + Character Skin System
// STORE_ITEMS is now the single source of truth for every item in the game.
// Each entry declares:
//   type    : store category ('skin' | 'primaryGun' | 'secondaryGun' | 'primaryKnife' | 'secondaryKnife')
//   slot    : the loadout slot the item equips into
//   cost    : coin price (0 = default item every account owns permanently)
//   file    : GLB model file for skins (client uses this to load the model)
//   profile : weapon behaviour profile used by damage rules
//             ('primary' | 'secondary' | 'melee' | 'thrown', null for skins)
//   tracer  : hex colour used for the hitscan beam of equipped guns/knives

// --- Character Skin System: Starter definitions ---
const MALE_STARTER_ID = 'Casual_Character';
const FEMALE_STARTER_ID = 'Casual_w';
const STARTER_SKIN_IDS = [MALE_STARTER_ID, FEMALE_STARTER_ID];
const FREE_WEAPON_IDS = [
  'standardRifle',
  'militiaCarbine',
  'sidearmPistol',
  'watchman9mm',
  'fieldBlade',
  'throwingKnife',
  'Arrow'
];

const STORE_ITEMS = {
  // — Default Starter Skins (free) —
  Casual_Character: { id: 'Casual_Character', name: 'Casual Character', file: 'Casual_Character.glb', cost: 0, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Casual_w: { id: 'Casual_w', name: 'Casual Female', file: 'Casual_w.glb', cost: 0, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },

  // — Store Catalog: 19 skins ordered by price (ascending) —
  Beach_Character: { id: 'Beach_Character', name: 'Beach Character', file: 'Beach_Character.glb', cost: 500, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Casual_w2: { id: 'Casual_w2', name: 'Casual Female 2', file: 'Casual_w2.glb', cost: 500, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Farmer: { id: 'Farmer', name: 'Farmer', file: 'Farmer.glb', cost: 600, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Hoodie_Character: { id: 'Hoodie_Character', name: 'Hoodie Character', file: 'Hoodie_Character.glb', cost: 600, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Worker: { id: 'Worker', name: 'Worker', file: 'Worker.glb', cost: 600, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Worker_w: { id: 'Worker_w', name: 'Worker Female', file: 'Worker_w.glb', cost: 600, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Adventurer: { id: 'Adventurer', name: 'Adventurer', file: 'Adventurer.glb', cost: 650, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Business_Man: { id: 'Business_Man', name: 'Business Man', file: 'Business_Man.glb', cost: 700, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Adventurer_w: { id: 'Adventurer_w', name: 'Adventurer Female', file: 'Adventurer_w.glb', cost: 750, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Punk: { id: 'Punk', name: 'Punk', file: 'Punk.glb', cost: 800, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Suit_w: { id: 'Suit_w', name: 'Suit Female', file: 'Suit_w.glb', cost: 800, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Medieval_w: { id: 'Medieval_w', name: 'Medieval Female', file: 'Medieval_w.glb', cost: 850, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Soldier_w: { id: 'Soldier_w', name: 'Soldier Female', file: 'Soldier_w.glb', cost: 850, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Punk_w: { id: 'Punk_w', name: 'Punk Female', file: 'Punk_w.glb', cost: 900, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Swat: { id: 'Swat', name: 'SWAT', file: 'Swat.glb', cost: 950, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  King: { id: 'King', name: 'King', file: 'King.glb', cost: 1500, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Witch_w: { id: 'Witch_w', name: 'Witch Female', file: 'Witch_w.glb', cost: 1500, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Sci_Fi_Character_w: { id: 'Sci_Fi_Character_w', name: 'Sci-Fi Character Female', file: 'Sci_Fi_Character_w.glb', cost: 2500, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },
  Astronaut: { id: 'Astronaut', name: 'Astronaut', file: 'Astronaut.glb', cost: 3000, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null },

  // — Legacy compatibility (old accounts) —
  default: { id: 'default', name: 'Standard Uniform', file: 'Casual_Character.glb', cost: 0, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null, legacy: true },
  shadowHunter: { id: 'shadowHunter', name: 'Shadow Hunter Skin', file: 'Casual_Character.glb', cost: 500, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null, legacy: true },
  steelProp: { id: 'steelProp', name: 'Steel Prop Crate', file: 'Casual_w.glb', cost: 500, type: 'skin', slot: 'equippedSkin', profile: null, tracer: null, legacy: true },

  // — 11 Legendary Weapons (Gold/Legendary tier) —
  'l.arcSidearm': { id: 'l.arcSidearm', name: 'Arc Sidearm', file: 'l.arcSidearm.glb', thumb: '/store/weapons/l.arcsidearm.png', cost: 2200, type: 'hunterWeapon', slot: 'secondaryGun', profile: 'secondary', tracer: 0xffd700, isLegendary: true },
  'l.eclipseRifle': { id: 'l.eclipseRifle', name: 'Eclipse Rifle', file: 'l.eclipseRifle.glb', thumb: '/store/weapons/l.eclipserifle.png', cost: 2500, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xffd700, isLegendary: true },
  'l.hyperionMK2': { id: 'l.hyperionMK2', name: 'Hyperion MK-II', file: 'l.hyperionMK2.glb', thumb: '/store/weapons/l.hyperionmk2.png', cost: 2800, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xffd700, isLegendary: true },
  'l.ionStriker': { id: 'l.ionStriker', name: 'Ion Striker', file: 'l.ionStriker.glb', thumb: '/store/weapons/l.ionstriker.png', cost: 2600, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0x66ccff, isLegendary: true },
  'l.nova7Blaster': { id: 'l.nova7Blaster', name: 'Nova-7 Blaster', file: 'l.nova7Blaster.glb', thumb: '/store/weapons/l.nova7blaster.png', cost: 2700, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xff6600, isLegendary: true },
  'l.photonRipper': { id: 'l.photonRipper', name: 'Photon Ripper', file: 'l.photonRipper.glb', thumb: '/store/weapons/l.photonripper.png', cost: 2500, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xffd700, isLegendary: true },
  'l.railghostX1': { id: 'l.railghostX1', name: 'Railghost X1', file: 'l.railghostX1.glb', thumb: '/store/weapons/l.railghostx1.png', cost: 3000, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0x00ffff, isLegendary: true },
  'l.spectreXCarbine': { id: 'l.spectreXCarbine', name: 'Spectre-X Carbine', file: 'l.spectreXCarbine.glb', thumb: '/store/weapons/l.spectrexcarbine.png', cost: 2500, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xffd700, isLegendary: true },
  'l.vanguardPulseAR': { id: 'l.vanguardPulseAR', name: 'Vanguard Pulse AR', file: 'l.vanguardPulseAR.glb', thumb: '/store/weapons/l.vanguardpulsear.png', cost: 2750, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xffd700, isLegendary: true },
  'l.voidLance': { id: 'l.voidLance', name: 'Void Lance', file: 'l.voidLance.glb', thumb: '/store/weapons/l.voidlance.png', cost: 2600, type: 'hunterWeapon', slot: 'secondaryGun', profile: 'secondary', tracer: 0xcc66ff, isLegendary: true },
  'l.volt9Auto': { id: 'l.volt9Auto', name: 'Volt-9 Auto', file: 'l.volt9Auto.glb', thumb: '/store/weapons/l.volt9auto.png', cost: 2400, type: 'hunterWeapon', slot: 'secondaryGun', profile: 'secondary', tracer: 0xffd700, isLegendary: true },

  // — 42 Standard Weapons —
  alleySweeper: { id: 'alleySweeper', name: 'Alley Sweeper', file: 'alleySweeper.glb', thumb: '/store/weapons/alleySweeper.png', cost: 800, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xffe27a },
  ammopistol: { id: 'ammopistol', name: 'Ammo Pistol', file: 'ammopistol.glb', thumb: '/store/weapons/ammopistol.png', cost: 500, type: 'hunterWeapon', slot: 'secondaryGun', profile: 'secondary', tracer: 0xffc27a },
  ammoshotgun: { id: 'ammoshotgun', name: 'Ammo Shotgun', file: 'ammoshotgun.glb', thumb: '/store/weapons/ammoshotgun.png', cost: 700, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xffd08a },
  ammosniper: { id: 'ammosniper', name: 'Ammo Sniper', file: 'ammosniper.glb', thumb: '/store/weapons/ammosniper.png', cost: 950, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0x9fd8ff },
  Arrow: { id: 'Arrow', name: 'Arrow', file: 'Arrow.glb', thumb: '/store/weapons/Arrow.png', cost: 500, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0x9fd8ff },
  blackoutAR: { id: 'blackoutAR', name: 'Blackout AR', file: 'blackoutAR.glb', thumb: '/store/weapons/blackoutAR.png', cost: 850, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xffe27a },
  bloodfangDagger: { id: 'bloodfangDagger', name: 'Bloodfang Dagger', file: 'bloodfangDagger.glb', thumb: '/store/weapons/bloodfangDagger.png', cost: 600, type: 'propWeapon', slot: 'primaryKnife', profile: 'melee', tracer: null },
  bonecrusher: { id: 'bonecrusher', name: 'Bonecrusher', file: 'bonecrusher.glb', thumb: '/store/weapons/bonecrusher.png', cost: 750, type: 'propWeapon', slot: 'primaryKnife', profile: 'melee', tracer: null },
  breacher12G: { id: 'breacher12G', name: 'Breacher 12G', file: 'breacher12G.glb', thumb: '/store/weapons/breacher12G.png', cost: 800, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xffd08a },
  cryptkeeperAuto: { id: 'cryptkeeperAuto', name: 'Cryptkeeper Auto', file: 'cryptkeeperAuto.glb', thumb: '/store/weapons/cryptkeeperAuto.png', cost: 900, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xffe27a },
  cursedCleaver: { id: 'cursedCleaver', name: 'Cursed Cleaver', file: 'cursedCleaver.glb', thumb: '/store/weapons/cursedCleaver.png', cost: 700, type: 'propWeapon', slot: 'primaryKnife', profile: 'melee', tracer: null },
  duskbreakerAR: { id: 'duskbreakerAR', name: 'Duskbreaker AR', file: 'duskbreakerAR.glb', thumb: '/store/weapons/duskbreakerAR.png', cost: 850, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xff8c42 },
  fieldBlade: { id: 'fieldBlade', name: 'Field Blade', file: 'fieldBlade.glb', thumb: '/store/weapons/fieldBlade.png', cost: 0, type: 'propWeapon', slot: 'primaryKnife', profile: 'melee', tracer: null },
  ghostblade: { id: 'ghostblade', name: 'Ghostblade', file: 'ghostblade.glb', thumb: '/store/weapons/ghostblade.png', cost: 850, type: 'propWeapon', slot: 'primaryKnife', profile: 'melee', tracer: null },
  graveyardPump: { id: 'graveyardPump', name: 'Graveyard Pump', file: 'graveyardPump.glb', thumb: '/store/weapons/graveyardPump.png', cost: 750, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xffd08a },
  grimHarvester: { id: 'grimHarvester', name: 'Grim Harvester', file: 'grimHarvester.glb', thumb: '/store/weapons/grimHarvester.png', cost: 950, type: 'propWeapon', slot: 'primaryKnife', profile: 'melee', tracer: null },
  hellhoundMK3: { id: 'hellhoundMK3', name: 'Hellhound MK-III', file: 'hellhoundMK3.glb', thumb: '/store/weapons/hellhoundMK3.png', cost: 950, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xff8c42 },
  hollowPointMK4: { id: 'hollowPointMK4', name: 'Hollow Point MK-IV', file: 'hollowPointMK4.glb', thumb: '/store/weapons/hollowPointMK4.png', cost: 900, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xffe27a },
  ironJudge44: { id: 'ironJudge44', name: 'Iron Judge .44', file: 'ironJudge44.glb', thumb: '/store/weapons/ironJudge44.png', cost: 750, type: 'hunterWeapon', slot: 'secondaryGun', profile: 'secondary', tracer: 0xffc27a },
  ironPry: { id: 'ironPry', name: 'Iron Pry', file: 'ironPry.glb', thumb: '/store/weapons/ironPry.png', cost: 450, type: 'propWeapon', slot: 'primaryKnife', profile: 'melee', tracer: null },
  marshCarver: { id: 'marshCarver', name: 'Marsh Carver', file: 'marshCarver.glb', thumb: '/store/weapons/marshCarver.png', cost: 650, type: 'propWeapon', slot: 'primaryKnife', profile: 'melee', tracer: null },
  militiaCarbine: { id: 'militiaCarbine', name: 'Militia Carbine', file: 'militiaCarbine.glb', thumb: '/store/weapons/militiaCarbine.png', cost: 800, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xffe27a },
  nightshadePistol: { id: 'nightshadePistol', name: 'Nightshade Tactical', file: 'nightshadePistol.glb', thumb: '/store/weapons/nightshadePistol.png', cost: 650, type: 'hunterWeapon', slot: 'secondaryGun', profile: 'secondary', tracer: 0xffc27a },
  nightwatchDMR: { id: 'nightwatchDMR', name: 'Nightwatch DMR', file: 'nightwatchDMR.glb', thumb: '/store/weapons/nightwatchDMR.png', cost: 900, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0x9fd8ff },
  outlawRevolver: { id: 'outlawRevolver', name: 'Outlaw Six-Shooter', file: 'outlawRevolver.glb', thumb: '/store/weapons/outlawRevolver.png', cost: 700, type: 'hunterWeapon', slot: 'secondaryGun', profile: 'secondary', tracer: 0xffc27a },
  paleRider: { id: 'paleRider', name: 'Pale Rider', file: 'paleRider.glb', thumb: '/store/weapons/paleRider.png', cost: 800, type: 'hunterWeapon', slot: 'secondaryGun', profile: 'secondary', tracer: 0xffc27a },
  Quiver: { id: 'Quiver', name: 'Quiver', file: 'Quiver.glb', thumb: '/store/weapons/Quiver.png', cost: 600, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0x9fd8ff },
  reapersEye: { id: 'reapersEye', name: "Reaper's Eye", file: 'reapersEye.glb', thumb: '/store/weapons/reapersEye.png', cost: 1000, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xff8c42 },
  rustbolt308: { id: 'rustbolt308', name: 'Rustbolt .308', file: 'rustbolt308.glb', thumb: '/store/weapons/rustbolt308.png', cost: 850, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xffe27a },
  rustyJaw: { id: 'rustyJaw', name: 'Rusty Jaw', file: 'rustyJaw.glb', thumb: '/store/weapons/rustyJaw.png', cost: 500, type: 'propWeapon', slot: 'primaryKnife', profile: 'melee', tracer: null },
  rustyShiv: { id: 'rustyShiv', name: 'Rusty Shiv', file: 'rustyShiv.glb', thumb: '/store/weapons/rustyShiv.png', cost: 400, type: 'propWeapon', slot: 'primaryKnife', profile: 'melee', tracer: null },
  shadow45: { id: 'shadow45', name: 'Shadow .45', file: 'shadow45.glb', thumb: '/store/weapons/shadow45.png', cost: 600, type: 'hunterWeapon', slot: 'secondaryGun', profile: 'secondary', tracer: 0xffc27a },
  shadowFang: { id: 'shadowFang', name: 'Shadow Fang', file: 'shadowFang.glb', thumb: '/store/weapons/shadowFang.png', cost: 800, type: 'propWeapon', slot: 'primaryKnife', profile: 'melee', tracer: null },
  silentStalker: { id: 'silentStalker', name: 'Silent Stalker', file: 'silentStalker.glb', thumb: '/store/weapons/silentStalker.png', cost: 750, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0x9fd8ff },
  skullcracker: { id: 'skullcracker', name: 'Skullcracker', file: 'skullcracker.glb', thumb: '/store/weapons/skullcracker.png', cost: 750, type: 'propWeapon', slot: 'primaryKnife', profile: 'melee', tracer: null },
  slaughterhouseCleaver: { id: 'slaughterhouseCleaver', name: 'Slaughterhouse Cleaver', file: 'slaughterhouseCleaver.glb', thumb: '/store/weapons/slaughterhouseCleaver.png', cost: 850, type: 'propWeapon', slot: 'primaryKnife', profile: 'melee', tracer: null },
  timberRipper: { id: 'timberRipper', name: 'Timber Ripper', file: 'timberRipper.glb', thumb: '/store/weapons/timberRipper.png', cost: 700, type: 'propWeapon', slot: 'primaryKnife', profile: 'melee', tracer: null },
  trackersEdge: { id: 'trackersEdge', name: "Tracker's Edge", file: 'trackersEdge.glb', thumb: '/store/weapons/trackersEdge.png', cost: 650, type: 'propWeapon', slot: 'primaryKnife', profile: 'melee', tracer: null },
  watchman9mm: { id: 'watchman9mm', name: 'Watchman 9mm', file: 'watchman9mm.glb', thumb: '/store/weapons/watchman9mm.png', cost: 550, type: 'hunterWeapon', slot: 'secondaryGun', profile: 'secondary', tracer: 0xffc27a },
  whisperingRecurve: { id: 'whisperingRecurve', name: 'Whispering Recurve', file: 'whisperingRecurve.glb', thumb: '/store/weapons/whisperingRecurve.png', cost: 800, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0x9fd8ff },
  widowmaker: { id: 'widowmaker', name: 'Widowmaker', file: 'widowmaker.glb', thumb: '/store/weapons/widowmaker.png', cost: 950, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0x9fd8ff },
  wraithLongshot: { id: 'wraithLongshot', name: 'Wraith Longshot', file: 'wraithLongshot.glb', thumb: '/store/weapons/wraithLongshot.png', cost: 1100, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0x9fd8ff },

  // — Legacy weapon aliases (for legacy account loadouts) —
  standardRifle: { id: 'standardRifle', name: 'Militia Carbine', file: 'militiaCarbine.glb', thumb: '/store/weapons/militiaCarbine.png', cost: 0, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xffe27a, legacy: true },
  shotgun: { id: 'shotgun', name: 'Graveyard Pump', file: 'graveyardPump.glb', thumb: '/store/weapons/graveyardPump.png', cost: 700, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xffd08a, legacy: true },
  vulcanRifle: { id: 'vulcanRifle', name: 'Hellhound MK-III', file: 'hellhoundMK3.glb', thumb: '/store/weapons/hellhoundMK3.png', cost: 800, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0xff8c42, legacy: true },
  longshotMk2: { id: 'longshotMk2', name: 'Nightwatch DMR', file: 'nightwatchDMR.glb', thumb: '/store/weapons/nightwatchDMR.png', cost: 1200, type: 'hunterWeapon', slot: 'primaryGun', profile: 'primary', tracer: 0x9fd8ff, legacy: true },
  sidearmPistol: { id: 'sidearmPistol', name: 'Watchman 9mm', file: 'watchman9mm.glb', thumb: '/store/weapons/watchman9mm.png', cost: 0, type: 'hunterWeapon', slot: 'secondaryGun', profile: 'secondary', tracer: 0xffe27a, legacy: true },
  revolver: { id: 'revolver', name: 'Outlaw Six-Shooter', file: 'outlawRevolver.glb', thumb: '/store/weapons/outlawRevolver.png', cost: 700, type: 'hunterWeapon', slot: 'secondaryGun', profile: 'secondary', tracer: 0xffc27a, legacy: true },
  viperSMG: { id: 'viperSMG', name: 'Cryptkeeper Auto', file: 'cryptkeeperAuto.glb', thumb: '/store/weapons/cryptkeeperAuto.png', cost: 600, type: 'hunterWeapon', slot: 'secondaryGun', profile: 'secondary', tracer: 0xa2ff9f, legacy: true },
  carbonCleaver: { id: 'carbonCleaver', name: 'Cursed Cleaver', file: 'cursedCleaver.glb', thumb: '/store/weapons/cursedCleaver.png', cost: 400, type: 'propWeapon', slot: 'primaryKnife', profile: 'melee', tracer: null, legacy: true },
  throwingKnife: { id: 'throwingKnife', name: 'Throwing Knife', file: 'Arrow.glb', thumb: '/store/weapons/Arrow.png', cost: 0, type: 'propWeapon', slot: 'secondaryKnife', profile: 'thrown', tracer: 0x9fd8ff, legacy: true },
  phantomDagger: { id: 'phantomDagger', name: 'Bloodfang Dagger', file: 'bloodfangDagger.glb', thumb: '/store/weapons/bloodfangDagger.png', cost: 650, type: 'propWeapon', slot: 'secondaryKnife', profile: 'thrown', tracer: 0xd8a2ff, legacy: true }
};

// Scan public/Skins/Weapons/ (for .glb models) and public/store/weapons/ (for .png thumbnails)
// and register every standard and legendary weapon in STORE_ITEMS so purchases and equips validate and save properly.
const WEAPONS_MODELS_DIR = path.join(__dirname, 'public', 'Skins', 'Weapons');
const WEAPONS_THUMBS_DIR = path.join(__dirname, 'public', 'store', 'weapons');

function formatWeaponDisplayName(id) {
  if (!id || typeof id !== 'string') return '';
  let clean = id.replace(/^.*[\\\/]/, '').replace(/\.glb$/i, '');
  if (clean.toLowerCase().startsWith('l.')) {
    clean = clean.slice(2);
  }
  const key = clean.toLowerCase();
  const map = {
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
  if (map[key]) return map[key];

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

function getWeaponSpecs(id) {
  const isLegendary = id.startsWith('l.');
  const s = isLegendary ? id.slice(2) : id;
  const lower = s.toLowerCase();

  // Legendary weapons (high-tier pricing)
  if (id === 'l.arcSidearm') return { slot: 'secondaryGun', type: 'hunterWeapon', profile: 'secondary', tracer: 0xffd700, cost: 2200 };
  if (id === 'l.volt9Auto') return { slot: 'secondaryGun', type: 'hunterWeapon', profile: 'secondary', tracer: 0xffd700, cost: 2400 };
  if (id === 'l.photonRipper') return { slot: 'primaryGun', type: 'hunterWeapon', profile: 'primary', tracer: 0xffd700, cost: 2500 };
  if (id === 'l.voidLance') return { slot: 'secondaryGun', type: 'hunterWeapon', profile: 'secondary', tracer: 0xcc66ff, cost: 2600 };
  if (id === 'l.eclipseRifle') return { slot: 'primaryGun', type: 'hunterWeapon', profile: 'primary', tracer: 0xffd700, cost: 2500 };
  if (id === 'l.spectreXCarbine') return { slot: 'primaryGun', type: 'hunterWeapon', profile: 'primary', tracer: 0xffd700, cost: 2500 };
  if (id === 'l.ionStriker') return { slot: 'primaryGun', type: 'hunterWeapon', profile: 'primary', tracer: 0x66ccff, cost: 2600 };
  if (id === 'l.nova7Blaster') return { slot: 'primaryGun', type: 'hunterWeapon', profile: 'primary', tracer: 0xff6600, cost: 2700 };
  if (id === 'l.vanguardPulseAR') return { slot: 'primaryGun', type: 'hunterWeapon', profile: 'primary', tracer: 0xffd700, cost: 2750 };
  if (id === 'l.hyperionMK2') return { slot: 'primaryGun', type: 'hunterWeapon', profile: 'primary', tracer: 0xffd700, cost: 2800 };
  if (id === 'l.railghostX1') return { slot: 'primaryGun', type: 'hunterWeapon', profile: 'primary', tracer: 0x00ffff, cost: 3000 };
  if (id === 'l.plasmaMortar') return { slot: 'primaryGun', type: 'hunterWeapon', profile: 'primary', tracer: 0x00ffcc, cost: 2800 };
  if (id === 'l.novaFrag') return { slot: 'secondaryGun', type: 'hunterWeapon', profile: 'secondary', tracer: 0xff9900, cost: 2500 };
  if (isLegendary) return { slot: 'primaryGun', type: 'hunterWeapon', profile: 'primary', tracer: 0xffd700, cost: 2500 };

  // Standard knives & melee (Prop weapons: knives, daggers, cleavers, shivs, katana, machete, axe, baseball bat, crowbar, sickle, sledge hammer, wrench)
  if (lower.includes('dagger') || lower.includes('blade') || lower.includes('cleaver') ||
    lower.includes('shiv') || lower.includes('jaw') || lower.includes('crusher') ||
    lower.includes('pry') || lower.includes('harvester') || lower.includes('cracker') ||
    lower.includes('ripper') || lower.includes('edge') || lower.includes('fang') || lower.includes('carver') ||
    lower.includes('katana') || lower.includes('machete') || lower.includes('axe') || lower.includes('bat') ||
    lower.includes('crowbar') || lower.includes('sickle') || lower.includes('hammer') || lower.includes('wrench')) {
    const costMap = {
      bloodfangDagger: 600, bonecrusher: 750, cursedCleaver: 700, fieldBlade: 0,
      ghostblade: 850, grimHarvester: 950, ironPry: 450, marshCarver: 650,
      rustyJaw: 500, rustyShiv: 400, shadowFang: 800, skullcracker: 750,
      slaughterhouseCleaver: 850, timberRipper: 700, trackersEdge: 650
    };
    return { slot: 'primaryKnife', type: 'propWeapon', profile: 'melee', tracer: null, cost: costMap[id] !== undefined ? costMap[id] : 600 };
  }

  // Standard secondary guns (pistols / revolvers / sidearms)
  if (lower.includes('pistol') || lower.includes('revolver') || lower.includes('judge') ||
    lower.includes('rider') || lower.includes('45') || lower.includes('9mm')) {
    const costMap = {
      ammopistol: 500, ironJudge44: 750, nightshadePistol: 650, outlawRevolver: 700,
      paleRider: 800, shadow45: 600, watchman9mm: 550
    };
    return { slot: 'secondaryGun', type: 'hunterWeapon', profile: 'secondary', tracer: 0xffc27a, cost: costMap[id] !== undefined ? costMap[id] : 600 };
  }

  // Standard primary guns (rifles / shotguns / snipers / SMGs / bows / crossbows)
  const costMap = {
    alleySweeper: 800, ammoshotgun: 700, ammosniper: 950, Arrow: 500, blackoutAR: 850,
    breacher12G: 800, cryptkeeperAuto: 900, duskbreakerAR: 850, graveyardPump: 750,
    hellhoundMK3: 950, hollowPointMK4: 900, militiaCarbine: 800, nightwatchDMR: 900,
    pulseShredderX9: 850, Quiver: 600, reapersEye: 1000, rustbolt308: 850,
    silentStalker: 750, whisperingRecurve: 800, widowmaker: 950, wraithLongshot: 1100
  };
  return { slot: 'primaryGun', type: 'hunterWeapon', profile: 'primary', tracer: 0xffe27a, cost: costMap[id] !== undefined ? costMap[id] : 800 };
}

function scanAndRegisterWeapons() {
  try {
    if (fs.existsSync(WEAPONS_MODELS_DIR)) {
      const glbFiles = fs.readdirSync(WEAPONS_MODELS_DIR).filter(f => f.toLowerCase().endsWith('.glb'));
      const thumbFiles = fs.existsSync(WEAPONS_THUMBS_DIR) ? fs.readdirSync(WEAPONS_THUMBS_DIR) : [];
      const thumbMap = new Map();
      for (const tf of thumbFiles) {
        thumbMap.set(tf.toLowerCase(), tf);
      }

      let standardCount = 0;
      let legendaryCount = 0;

      for (const file of glbFiles) {
        const id = file.replace(/\.glb$/i, '');
        const isLegendary = id.startsWith('l.');
        const specs = getWeaponSpecs(id);
        const name = formatWeaponDisplayName(id);

        const expectedThumb = `${id.toLowerCase()}.png`;
        const matchedThumb = thumbMap.get(expectedThumb) || `${id}.png`;
        const thumbUrl = `/store/weapons/${matchedThumb}`;

        const cost = (specs && specs.cost !== undefined) ? specs.cost : 800;

        if (!STORE_ITEMS[id]) {
          STORE_ITEMS[id] = {
            id,
            name,
            file,
            thumb: thumbUrl,
            cost,
            price: cost,
            type: specs.type,
            slot: specs.slot,
            profile: specs.profile,
            tracer: specs.tracer,
            isLegendary
          };
        } else {
          STORE_ITEMS[id].file = file;
          STORE_ITEMS[id].name = name;
          STORE_ITEMS[id].thumb = thumbUrl;
          if (isLegendary) STORE_ITEMS[id].isLegendary = true;
          if (STORE_ITEMS[id].cost === undefined) STORE_ITEMS[id].cost = cost;
          STORE_ITEMS[id].price = (STORE_ITEMS[id].price !== undefined) ? STORE_ITEMS[id].price : STORE_ITEMS[id].cost;
          if (specs.type) STORE_ITEMS[id].type = specs.type;
          if (specs.slot) STORE_ITEMS[id].slot = specs.slot;
          if (specs.profile) STORE_ITEMS[id].profile = specs.profile;
          if (specs.tracer !== undefined) STORE_ITEMS[id].tracer = specs.tracer;
        }

        if (isLegendary) {
          legendaryCount++;
        } else {
          standardCount++;
        }
      }

      console.log(`[server] Registered ${standardCount} standard and ${legendaryCount} legendary weapons (${glbFiles.length} total) from public/Skins/Weapons/ with zero errors`);
    }
  } catch (err) {
    console.error('[server] Error scanning weapons:', err);
  }
}
scanAndRegisterWeapons();

// Guarantee every item in STORE_ITEMS defines both cost and price
for (const item of Object.values(STORE_ITEMS)) {
  if (item && typeof item === 'object') {
    if (item.price === undefined && item.cost !== undefined) item.price = item.cost;
    if (item.cost === undefined && item.price !== undefined) item.cost = item.price;
  }
}

// The five persistent loadout slots stored on every player document.
const LOADOUT_SLOTS = ['equippedSkin', 'primaryGun', 'secondaryGun', 'primaryKnife', 'secondaryKnife'];

// Check whether an item is a Legendary Weapon
function isLegendaryWeapon(itemOrId) {
  if (!itemOrId) return false;
  if (typeof itemOrId === 'string') {
    let clean = itemOrId.trim().split('?')[0].split('#')[0];
    const parts = clean.split(/[\/\\]/);
    clean = parts[parts.length - 1].replace(/\.(glb|png|jpg|jpeg|webp)$/i, '').trim();
    if (clean.toLowerCase().startsWith('l.') || itemOrId.toLowerCase().startsWith('l.') || clean.toLowerCase().includes('legendary')) return true;
    const it = STORE_ITEMS[clean] || STORE_ITEMS[itemOrId];
    if (it && (it.isLegendary || (typeof it.id === 'string' && it.id.toLowerCase().startsWith('l.')))) return true;
    if (typeof findStoreItem === 'function') {
      const found = findStoreItem(clean) || findStoreItem(itemOrId);
      if (found && (found.isLegendary || (typeof found.id === 'string' && found.id.toLowerCase().startsWith('l.')))) return true;
    }
    return false;
  }
  if (typeof itemOrId === 'object') {
    return !!(itemOrId.isLegendary ||
      (typeof itemOrId.id === 'string' && itemOrId.id.toLowerCase().startsWith('l.')) ||
      (typeof itemOrId.file === 'string' && itemOrId.file.toLowerCase().startsWith('l.')));
  }
  return false;
}

// 2 main categories (Hunter & Prop) and 4 slots for equipped loadout weapons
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

function sanitizePropEquippedLoadout(equippedLoadout, legacyLoadout) {
  let changed = false;
  if (equippedLoadout && typeof equippedLoadout === 'object' && equippedLoadout.prop) {
    if (isLegendaryWeapon(equippedLoadout.prop.primary)) {
      equippedLoadout.prop.primary = DEFAULT_EQUIPPED_LOADOUT.prop.primary;
      changed = true;
    }
    if (isLegendaryWeapon(equippedLoadout.prop.secondary)) {
      equippedLoadout.prop.secondary = DEFAULT_EQUIPPED_LOADOUT.prop.secondary;
      changed = true;
    }
  }
  if (legacyLoadout && typeof legacyLoadout === 'object') {
    if (isLegendaryWeapon(legacyLoadout.primaryKnife)) {
      legacyLoadout.primaryKnife = DEFAULT_EQUIPPED_LOADOUT.prop.primary;
      changed = true;
    }
    if (isLegendaryWeapon(legacyLoadout.secondaryKnife)) {
      legacyLoadout.secondaryKnife = DEFAULT_EQUIPPED_LOADOUT.prop.secondary;
      changed = true;
    }
  }
  return changed;
}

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

// The free kit every account starts with (also used to migrate legacy docs).
// Male starter is the fallback default; female starter is also free.
const DEFAULT_LOADOUT = {
  equippedSkin: MALE_STARTER_ID,
  primaryGun: 'standardRifle',
  secondaryGun: 'sidearmPistol',
  primaryKnife: 'fieldBlade',
  secondaryKnife: 'throwingKnife'
};

// The free weapon kit every account owns permanently (see FREE_WEAPON_IDS above).
// The starter skin is NOT included here: it is granted as EXACTLY ONE item
// (based on the player's first-launch gender choice) so a female starter never
// receives the male uniform and vice-versa. See buildDefaultPlayerDoc() and
// normalizeInventory().
const DEFAULT_INVENTORY = FREE_WEAPON_IDS.slice();

// --- Character Skin System helpers ---

function resolveStarterId(input) {
  if (!input) return null;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return null;
    if (STARTER_SKIN_IDS.includes(trimmed)) return trimmed;
    const noExt = trimmed.replace(/\.glb$/i, '');
    if (STARTER_SKIN_IDS.includes(noExt)) return noExt;
    const lower = trimmed.toLowerCase();
    if (lower === 'female' || lower === 'f' || lower === 'woman' || lower === 'w' || lower === 'girl' || lower === 'female_starter') return FEMALE_STARTER_ID;
    if (lower === 'male' || lower === 'm' || lower === 'man' || lower === 'boy' || lower === 'male_starter') return MALE_STARTER_ID;
    if (lower === 'casual_character.glb' || lower === 'casual_character') return MALE_STARTER_ID;
    if (lower === 'casual_w.glb' || lower === 'casual_w' || lower === 'casual_female') return FEMALE_STARTER_ID;
    // If input is a free skin id, treat as starter choice
    if (STORE_ITEMS[trimmed] && STORE_ITEMS[trimmed].type === 'skin' && STORE_ITEMS[trimmed].cost === 0) {
      if (STARTER_SKIN_IDS.includes(STORE_ITEMS[trimmed].id)) return STORE_ITEMS[trimmed].id;
    }
    if (STORE_ITEMS[noExt] && STORE_ITEMS[noExt].type === 'skin' && STORE_ITEMS[noExt].cost === 0) {
      if (STARTER_SKIN_IDS.includes(STORE_ITEMS[noExt].id)) return STORE_ITEMS[noExt].id;
    }
    // Heuristic fallback
    if (lower.includes('female') && !lower.includes('male')) return FEMALE_STARTER_ID;
    if (lower === 'male' || lower.includes('male_starter')) return MALE_STARTER_ID;
    return null;
  }
  if (typeof input === 'object') {
    const candidates = [
      input.starterSkin,
      input.chosenStarter,
      input.starter,
      input.equippedSkin,
      input.skin,
      input.gender,
      input.sex,
      input.characterGender,
      input.playerGender,
      input.chosenGender,
      input.playerGenderChoice,
      input.skinChoice
    ];
    for (const c of candidates) {
      if (c == null) continue;
      const resolved = resolveStarterId(c);
      if (resolved) return resolved;
    }
    return null;
  }
  return null;
}

function getChosenStarterFromData(data) {
  const resolved = resolveStarterId(data);
  return resolved || MALE_STARTER_ID;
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

function normalizeLookupKey(str) {
  if (!str || typeof str !== 'string') return '';
  return str.toLowerCase()
    .split('?')[0].split('#')[0]
    .split(/[\/\\]/).pop()
    .replace(/\.(glb|png|jpg|jpeg|webp)$/i, '')
    .replace(/^l\./, '')
    .replace(/[\s\-_.]/g, '');
}

function findStoreItem(rawId) {
  if (!rawId) return null;
  if (typeof rawId === 'object') {
    rawId = rawId.itemId || rawId.id || rawId.weaponId || rawId.skinId || rawId.item || rawId.file || rawId.name || rawId.model || null;
  }
  if (!rawId || typeof rawId !== 'string') return null;
  rawId = rawId.trim();

  // 1. Direct key match
  if (STORE_ITEMS[rawId]) return STORE_ITEMS[rawId];

  // 2. Cleaned id match
  const clean = cleanItemId(rawId) || rawId;
  if (STORE_ITEMS[clean]) return STORE_ITEMS[clean];
  if (!clean.startsWith('l.') && STORE_ITEMS['l.' + clean]) return STORE_ITEMS['l.' + clean];
  if (clean.startsWith('l.') && STORE_ITEMS[clean.slice(2)]) return STORE_ITEMS[clean.slice(2)];

  // 3. Normalized / case-insensitive search
  const norm = normalizeLookupKey(rawId);
  if (!norm) return null;

  const isLegInput = clean.toLowerCase().startsWith('l.') || rawId.toLowerCase().startsWith('l.');

  for (const [key, item] of Object.entries(STORE_ITEMS)) {
    const isLegItem = key.startsWith('l.') || (item && item.isLegendary);
    if (isLegInput && !isLegItem) continue; // if caller explicitly requested legendary, prefer legendary
    if (normalizeLookupKey(key) === norm) return item;
    if (item.file && normalizeLookupKey(item.file) === norm) return item;
    if (item.name && normalizeLookupKey(item.name) === norm) return item;
    if (item.id && normalizeLookupKey(item.id) === norm) return item;
  }

  // Fallback: match without requiring legendary filter
  for (const [key, item] of Object.entries(STORE_ITEMS)) {
    if (normalizeLookupKey(key) === norm) return item;
    if (item.file && normalizeLookupKey(item.file) === norm) return item;
    if (item.name && normalizeLookupKey(item.name) === norm) return item;
    if (item.id && normalizeLookupKey(item.id) === norm) return item;
  }

  return null;
}

function itemForId(itemId) {
  return findStoreItem(itemId);
}

function isStarterOrFreeWeapon(weaponOrId) {
  if (!weaponOrId) return false;
  const rawId = (typeof weaponOrId === 'object') ? (weaponOrId.id || weaponOrId.file || '') : String(weaponOrId);
  const clean = cleanItemId(rawId) || rawId;
  const item = (typeof weaponOrId === 'object' && weaponOrId.type) ? weaponOrId : (findStoreItem(rawId) || findStoreItem(clean));

  if (item) {
    if ((typeof item.cost === 'number' && item.cost <= 0) || (typeof item.price === 'number' && item.price <= 0)) {
      return true;
    }
  }

  const freeNorms = new Set([
    'standardrifle',
    'militiacarbine',
    'sidearmpistol',
    'watchman9mm',
    'fieldblade',
    'throwingknife',
    'arrow'
  ]);

  if (freeNorms.has(normalizeLookupKey(rawId)) || freeNorms.has(normalizeLookupKey(clean))) {
    return true;
  }
  if (item) {
    if (freeNorms.has(normalizeLookupKey(item.id))) return true;
    if (item.file && freeNorms.has(normalizeLookupKey(item.file))) return true;
  }

  return false;
}

function matchesWeapon(candidateId, targetItem) {
  if (!candidateId || !targetItem) return false;
  if (typeof candidateId === 'object') {
    candidateId = candidateId.id || candidateId.file || candidateId.weaponId || candidateId.itemId || '';
  }
  if (typeof candidateId !== 'string' || !candidateId.trim()) return false;
  const targetId = targetItem.id;
  const targetFile = targetItem.file;

  if (candidateId === targetId) return true;
  if (candidateId.toLowerCase() === targetId.toLowerCase()) return true;

  const cleanCand = cleanItemId(candidateId);
  const cleanTarget = cleanItemId(targetId);
  if (cleanCand && cleanTarget && cleanCand.toLowerCase() === cleanTarget.toLowerCase()) return true;

  const normCand = normalizeLookupKey(candidateId);
  const normTarget = normalizeLookupKey(targetId);
  if (normCand && normTarget && normCand === normTarget) return true;

  if (targetFile) {
    const cleanFile = cleanItemId(targetFile);
    if (cleanCand && cleanFile && cleanCand.toLowerCase() === cleanFile.toLowerCase()) return true;
    const normFile = normalizeLookupKey(targetFile);
    if (normCand && normFile && normCand === normFile) return true;
  }

  const found = findStoreItem(candidateId);
  if (found && (found.id === targetId || (found.file && targetFile && found.file.toLowerCase() === targetFile.toLowerCase()))) {
    return true;
  }

  return false;
}

function checkWeaponOwnership(target, item, dbDoc) {
  if (!item) return false;
  if (isStarterOrFreeWeapon(item)) return true;

  const sources = [];
  if (target && typeof target === 'object') sources.push(target);
  if (dbDoc && typeof dbDoc === 'object' && dbDoc !== target) sources.push(dbDoc);

  const arrayKeys = [
    'inventory',
    'ownedWeapons',
    'ownedItems',
    'ownedPrimaryGuns',
    'ownedSecondaryGuns',
    'ownedGuns',
    'ownedKnives',
    'weapons',
    'items',
    'guns',
    'knives'
  ];

  for (const src of sources) {
    for (const key of arrayKeys) {
      const arr = src[key];
      if (Array.isArray(arr)) {
        for (const candidate of arr) {
          if (matchesWeapon(candidate, item)) return true;
        }
      }
    }

    if (src.equippedLoadout && typeof src.equippedLoadout === 'object') {
      const el = src.equippedLoadout;
      if (el.hunter) {
        if (matchesWeapon(el.hunter.primary, item) || matchesWeapon(el.hunter.secondary, item)) return true;
      }
      if (el.prop) {
        if (matchesWeapon(el.prop.primary, item) || matchesWeapon(el.prop.secondary, item)) return true;
      }
    }
    if (src.loadout && typeof src.loadout === 'object') {
      const l = src.loadout;
      if (matchesWeapon(l.primaryGun, item) || matchesWeapon(l.secondaryGun, item) ||
          matchesWeapon(l.primaryKnife, item) || matchesWeapon(l.secondaryKnife, item)) {
        return true;
      }
    }
  }

  return false;
}

// Normalizes an inventory: keeps known item ids, drops junk/dupes and
// guarantees the free weapon kit is present. `source` may be a plain array OR
// a wallet/player/doc object; when it is an object we read the account's chosen
// starter (from loadout.equippedSkin or the top-level equippedSkin mirror) so
// that ONLY that starter is kept and the opposite uniform is stripped — the
// starter is exclusive, never both. `preferredStarter` overrides the lookup.
function normalizeInventory(source, preferredStarter) {
  const set = new Set();

  const addResolvedItem = (id) => {
    if (!id) return;
    if (typeof id === 'object') {
      id = id.id || id.itemId || id.weaponId || id.skinId || id.file || id.name || null;
    }
    if (typeof id !== 'string') return;
    const trimmed = id.trim();
    if (!trimmed) return;
    if (trimmed === 'default') {
      set.add(MALE_STARTER_ID);
      return;
    }
    const found = findStoreItem(trimmed);
    if (found && found.id) {
      set.add(found.id);
      return;
    }
    const clean = cleanItemId(trimmed);
    if (STORE_ITEMS[clean]) set.add(clean);
    else if (STORE_ITEMS[trimmed]) set.add(trimmed);
  };

  if (Array.isArray(source)) {
    for (const id of source) addResolvedItem(id);
  } else if (source && typeof source === 'object') {
    const arrayKeys = [
      'inventory',
      'ownedSkins',
      'ownedWeapons',
      'ownedItems',
      'ownedPrimaryGuns',
      'ownedSecondaryGuns',
      'ownedGuns',
      'ownedKnives',
      'weapons',
      'items',
      'guns',
      'knives'
    ];
    for (const key of arrayKeys) {
      const arr = source[key];
      if (Array.isArray(arr)) {
        for (const id of arr) addResolvedItem(id);
      }
    }
  }

  for (const id of DEFAULT_INVENTORY) set.add(id); // free weapon kit, no starters
  for (const id of FREE_WEAPON_IDS) set.add(id);

  // If source carries a valid equipped skin, ensure it is preserved in inventory
  if (source && typeof source === 'object' && !Array.isArray(source)) {
    const eq = (source.loadout && source.loadout.equippedSkin) || source.equippedSkin;
    if (typeof eq === 'string' && STORE_ITEMS[eq] && STORE_ITEMS[eq].type === 'skin') {
      set.add(eq);
    }
  }

  // Resolve the single starter this account owns.
  let keep = preferredStarter;
  if (!keep && source && typeof source === 'object' && !Array.isArray(source)) {
    if (source.gender === 'female') keep = FEMALE_STARTER_ID;
    else if (source.gender === 'male') keep = MALE_STARTER_ID;
    else {
      const eq = (source.loadout && source.loadout.equippedSkin) || source.equippedSkin;
      if (typeof eq === 'string' && STARTER_SKIN_IDS.includes(eq)) keep = eq;
    }
  }
  if (keep && STARTER_SKIN_IDS.includes(keep)) {
    for (const id of STARTER_SKIN_IDS) if (id !== keep) set.delete(id);
    set.add(keep);
  } else if (source && typeof source === 'object' && !Array.isArray(source)) {
    if (set.has(FEMALE_STARTER_ID) && !set.has(MALE_STARTER_ID)) {
      set.delete(MALE_STARTER_ID);
      set.add(FEMALE_STARTER_ID);
    } else {
      // Default to the male starter, stripping female.
      for (const id of STARTER_SKIN_IDS) if (id !== MALE_STARTER_ID) set.delete(id);
      set.add(MALE_STARTER_ID);
    }
  }
  return Array.from(set);
}

// Normalizes the 4-slot weapon loadout across hunter & prop categories.
// Preserves previously equipped weapons from legacyLoadout or fallback to default starters.
function normalizeEquippedLoadout(equippedLoadout, inventory, legacyLoadout) {
  const owned = new Set(inventory || DEFAULT_INVENTORY);
  for (const id of FREE_WEAPON_IDS) owned.add(id);
  for (const [id, item] of Object.entries(STORE_ITEMS)) {
    if (item && ((typeof item.cost === 'number' && item.cost <= 0) || (typeof item.price === 'number' && item.price <= 0) || isStarterOrFreeWeapon(item))) {
      owned.add(id);
    }
  }

  const isWeaponValidForRole = (weaponId, expectedRole) => {
    if (!weaponId || typeof weaponId !== 'string') return false;
    const clean = cleanItemId(weaponId) || weaponId;
    const item = findStoreItem(weaponId) || findStoreItem(clean) || STORE_ITEMS[clean] || STORE_ITEMS[weaponId];
    if (!item || item.type === 'skin') return false;
    const isOwned = isStarterOrFreeWeapon(item) || isStarterOrFreeWeapon(weaponId) || isStarterOrFreeWeapon(clean) ||
      owned.has(item.id) || owned.has(weaponId) || owned.has(clean) ||
      Array.from(owned).some(candidate => matchesWeapon(candidate, item));
    if (!isOwned) return false;
    if (isLegendaryWeapon(item) || isLegendaryWeapon(weaponId) || isLegendaryWeapon(clean)) {
      if (expectedRole === 'prop') return false;
      if (expectedRole === 'hunter') return true;
    }
    if (expectedRole === 'hunter' && (item.type === 'propWeapon' || item.slot === 'primaryKnife' || item.slot === 'secondaryKnife')) {
      return false;
    }
    if (expectedRole === 'prop' && (item.type === 'hunterWeapon' || item.slot === 'primaryGun' || item.slot === 'secondaryGun')) {
      return false;
    }
    return true;
  };

  const resolveSlot = (eqWeapon, legWeapon, role, slot) => {
    if (isWeaponValidForRole(eqWeapon, role)) {
      const item = findStoreItem(eqWeapon) || STORE_ITEMS[eqWeapon] || STORE_ITEMS[cleanItemId(eqWeapon)];
      return item ? item.id : eqWeapon;
    }
    if (isWeaponValidForRole(legWeapon, role)) {
      const item = findStoreItem(legWeapon) || STORE_ITEMS[legWeapon] || STORE_ITEMS[cleanItemId(legWeapon)];
      return item ? item.id : legWeapon;
    }
    return DEFAULT_EQUIPPED_LOADOUT[role][slot];
  };

  const eq = (equippedLoadout && typeof equippedLoadout === 'object') ? equippedLoadout : {};
  const leg = (legacyLoadout && typeof legacyLoadout === 'object') ? legacyLoadout : {};

  return {
    hunter: {
      primary: resolveSlot(eq.hunter && eq.hunter.primary, leg.primaryGun, 'hunter', 'primary'),
      secondary: resolveSlot(eq.hunter && eq.hunter.secondary, leg.secondaryGun, 'hunter', 'secondary')
    },
    prop: {
      primary: resolveSlot(eq.prop && eq.prop.primary, leg.primaryKnife, 'prop', 'primary'),
      secondary: resolveSlot(eq.prop && eq.prop.secondary, leg.secondaryKnife, 'prop', 'secondary')
    }
  };
}

function assignPlayerRoleWeapons(player, initialSlot = 'primary') {
  if (!player) return;
  if (player.equippedLoadout) {
    const changed = sanitizePropEquippedLoadout(player.equippedLoadout, player.loadout);
    if (changed && dbPlayers && player.playerId && player.isRegistered) {
      dbPlayers.updateOne({ _id: player.playerId }, {
        $set: {
          'equippedLoadout.prop': player.equippedLoadout.prop,
          'loadout.primaryKnife': player.equippedLoadout.prop.primary,
          'loadout.secondaryKnife': player.equippedLoadout.prop.secondary
        }
      }).catch(() => {});
    }
  }
  const role = (player.role === 'prop') ? 'prop' : 'hunter';
  const loadout = player.equippedLoadout || DEFAULT_EQUIPPED_LOADOUT;
  const roleLoadout = (loadout && loadout[role]) || DEFAULT_EQUIPPED_LOADOUT[role];

  player.roleWeapons = {
    primary: roleLoadout.primary || DEFAULT_EQUIPPED_LOADOUT[role].primary,
    secondary: roleLoadout.secondary || DEFAULT_EQUIPPED_LOADOUT[role].secondary
  };
  player.activeWeaponSlot = (initialSlot === 'secondary') ? 'secondary' : 'primary';
  player.activeWeaponId = player.roleWeapons[player.activeWeaponSlot];
}

// Normalizes a loadout object: every slot must reference an OWNED item or it
// falls back to that slot's default. Legacy docs stored the skin at the top
// level (`equippedSkin`) — `legacyEquippedSkin` migrates it forward.
function normalizeLoadout(loadout, inventory, legacyEquippedSkin) {
  const owned = new Set(inventory || DEFAULT_INVENTORY);
  const source = (loadout && typeof loadout === 'object') ? loadout : {};
  if (!source.equippedSkin && typeof legacyEquippedSkin === 'string') {
    source.equippedSkin = legacyEquippedSkin;
  }
  // Migrate legacy 'default' id
  if (source.equippedSkin === 'default') source.equippedSkin = MALE_STARTER_ID;
  // Default for a slot, falling back to the owned starter for equippedSkin so a
  // player never equips a starter they do not own.
  const fallbackFor = (slot) => {
    if (slot === 'equippedSkin') {
      const ownedStarter = STARTER_SKIN_IDS.find((id) => owned.has(id));
      return ownedStarter || DEFAULT_LOADOUT.equippedSkin;
    }
    return DEFAULT_LOADOUT[slot];
  };
  const normalized = {};
  for (const slot of LOADOUT_SLOTS) {
    const wanted = typeof source[slot] === 'string' ? source[slot] : fallbackFor(slot);
    const finalWanted = wanted === 'default' ? MALE_STARTER_ID : wanted;
    if (slot === 'equippedSkin') {
      // In server.js, NEVER overwrite a player's equippedSkin with the default Male/Female skin
      // unless equippedSkin is genuinely empty/null or explicitly set to default.
      if (STORE_ITEMS[finalWanted] && STORE_ITEMS[finalWanted].type === 'skin' && finalWanted !== 'default') {
        normalized[slot] = finalWanted;
        owned.add(finalWanted);
      } else {
        normalized[slot] = fallbackFor(slot);
      }
    } else {
      normalized[slot] = (STORE_ITEMS[finalWanted] && owned.has(finalWanted)) ? finalWanted : fallbackFor(slot);
    }
  }
  // Ensure equippedSkin always has a valid starter fallback
  if (!STORE_ITEMS[normalized.equippedSkin]) {
    normalized.equippedSkin = MALE_STARTER_ID;
  }
  return normalized;
}

// Parses a raw Mongo player document into the canonical wallet shape used
// everywhere else (in-memory wallet, live player object, socket payloads).
function parseWalletDoc(doc) {
  const inventory = normalizeInventory(doc); // doc object → derives the single owned starter
  const equippedLoadout = normalizeEquippedLoadout(doc && doc.equippedLoadout, inventory, doc && doc.loadout);
  const loadout = normalizeLoadout(doc && doc.loadout, inventory, doc && doc.equippedSkin);
  // Keep legacy loadout in sync with equippedLoadout
  loadout.primaryGun = equippedLoadout.hunter.primary;
  loadout.secondaryGun = equippedLoadout.hunter.secondary;
  loadout.primaryKnife = equippedLoadout.prop.primary;
  loadout.secondaryKnife = equippedLoadout.prop.secondary;

  let gender = (doc && typeof doc.gender === 'string') ? doc.gender.toLowerCase() : null;
  let genderLocked = !!(doc && doc.genderLocked);
  if (gender !== 'male' && gender !== 'female') gender = null;
  if (!gender && doc) {
    const starterId = (doc.loadout && doc.loadout.equippedSkin) || doc.equippedSkin;
    if (starterId === FEMALE_STARTER_ID) { gender = 'female'; }
    else if (starterId === MALE_STARTER_ID) { gender = 'male'; }
    else if (Array.isArray(doc.inventory)) {
      if (doc.inventory.includes(FEMALE_STARTER_ID) && !doc.inventory.includes(MALE_STARTER_ID)) gender = 'female';
      else if (doc.inventory.includes(MALE_STARTER_ID) && !doc.inventory.includes(FEMALE_STARTER_ID)) gender = 'male';
    }
  }
  const ownedSkins = inventory.filter(id => STORE_ITEMS[id] && STORE_ITEMS[id].type === 'skin');
  const ownedWeapons = inventory.filter(id => STORE_ITEMS[id] && STORE_ITEMS[id].type !== 'skin');

  return {
    coins: (doc && typeof doc.coins === 'number') ? doc.coins : 0,
    inventory,
    ownedSkins,
    ownedWeapons,
    ownedItems: inventory,
    loadout,
    equippedLoadout,
    // Top-level mirror kept in the document for older clients / tools:
    equippedSkin: loadout.equippedSkin,
    equippedItems: loadout,
    isRegistered: !!(doc && doc.isRegistered),
    username: (doc && doc.username) || null,
    gender,
    genderLocked
  };
}

// The document shape created for brand-new accounts.
// chosenStarterInput can be gender string, skin id, or object containing gender.
function buildDefaultPlayerDoc(playerId, chosenStarterInput, isExplicit = false) {
  const chosenId = resolveStarterId(chosenStarterInput) || MALE_STARTER_ID;
  const inventorySet = new Set([...DEFAULT_INVENTORY, chosenId]);
  // Ensure chosen starter is definitely included
  inventorySet.add(chosenId);
  const equippedLoadout = cloneEquippedLoadout(DEFAULT_EQUIPPED_LOADOUT);
  const loadout = {
    equippedSkin: chosenId,
    primaryGun: equippedLoadout.hunter.primary,
    secondaryGun: equippedLoadout.hunter.secondary,
    primaryKnife: equippedLoadout.prop.primary,
    secondaryKnife: equippedLoadout.prop.secondary
  };
  const resolvedGender = chosenId === FEMALE_STARTER_ID ? 'female' : 'male';
  const hasGenderChoice = isExplicit || !!chosenStarterInput;
  return {
    _id: playerId,
    coins: 0,
    inventory: Array.from(inventorySet),
    loadout,
    equippedLoadout,
    equippedSkin: chosenId,
    gender: hasGenderChoice ? resolvedGender : null,
    genderLocked: hasGenderChoice,
    isRegistered: false,
    username: null
  };
}

// Ensures the player document exists before an atomic wallet update runs
// (the conditional updates below deliberately do NOT upsert, so a missing
// document would otherwise silently fail the purchase).
async function ensurePlayerDoc(playerId, chosenStarterInput) {
  if (!dbPlayers || !playerId) return;
  const chosenId = resolveStarterId(chosenStarterInput) || MALE_STARTER_ID;
  const defaultDoc = buildDefaultPlayerDoc(playerId, chosenId, !!chosenStarterInput);
  await dbPlayers.updateOne(
    { _id: playerId },
    { $setOnInsert: defaultDoc },
    { upsert: true }
  );
}

// Writes a normalized wallet back to the database (lazy schema migration).
function persistNormalizedWallet(playerId, parsed) {
  if (!dbPlayers || !playerId || !parsed) return Promise.resolve();
  const updateFields = {
    coins: parsed.coins,
    inventory: parsed.inventory,
    ownedSkins: parsed.ownedSkins || (Array.isArray(parsed.inventory) ? parsed.inventory.filter(id => STORE_ITEMS[id] && STORE_ITEMS[id].type === 'skin') : []),
    ownedWeapons: parsed.ownedWeapons || (Array.isArray(parsed.inventory) ? parsed.inventory.filter(id => STORE_ITEMS[id] && STORE_ITEMS[id].type !== 'skin') : []),
    loadout: parsed.loadout,
    equippedLoadout: parsed.equippedLoadout || cloneEquippedLoadout(DEFAULT_EQUIPPED_LOADOUT),
    equippedSkin: parsed.equippedSkin
  };
  if (parsed.gender) updateFields.gender = parsed.gender;
  if (typeof parsed.genderLocked === 'boolean') updateFields.genderLocked = parsed.genderLocked;
  return dbPlayers.updateOne(
    { _id: playerId },
    {
      $set: updateFields
    },
    { upsert: true }
  );
}

function guestDisplayName(playerId) {
  const id = String(playerId || '????');
  return 'Guest_' + id.slice(-4);
}

function accountDisplayName(docOrPlayer, playerId) {
  if (docOrPlayer && docOrPlayer.isRegistered && docOrPlayer.username) {
    return String(docOrPlayer.username);
  }
  return guestDisplayName(playerId || (docOrPlayer && docOrPlayer.playerId) || '');
}

function emitWallet(socket, player) {
  if (!socket || !player) return;
  const inventory = normalizeInventory(player); // player object → keeps a single starter
  const equippedLoadout = normalizeEquippedLoadout(player.equippedLoadout, inventory, player.loadout);
  const loadout = normalizeLoadout(player.loadout, inventory, player.equippedSkin);
  loadout.primaryGun = equippedLoadout.hunter.primary;
  loadout.secondaryGun = equippedLoadout.hunter.secondary;
  loadout.primaryKnife = equippedLoadout.prop.primary;
  loadout.secondaryKnife = equippedLoadout.prop.secondary;
  const coins = player.coins || 0;
  const ownedSkins = inventory.filter(id => STORE_ITEMS[id] && STORE_ITEMS[id].type === 'skin');
  const ownedWeapons = inventory.filter(id => STORE_ITEMS[id] && STORE_ITEMS[id].type !== 'skin');
  socket.emit('walletUpdate', {
    coins,
    inventory,
    ownedSkins,
    ownedWeapons,
    ownedItems: inventory,
    loadout,
    equippedLoadout,
    // Mirror of loadout.equippedSkin for legacy client logic:
    equippedSkin: loadout.equippedSkin,
    equippedItems: loadout,
    isRegistered: !!player.isRegistered,
    username: player.username || null,
    displayName: player.displayName || accountDisplayName(player, player.playerId),
    gender: player.gender || null,
    genderLocked: !!player.genderLocked
  });
}
const LEADERBOARD_SIZE = 10;
const RADAR_RANGE = 2100;

const ZONE_DEFINITIONS = {
  oldCityCenter: { id: 'oldCityCenter', name: 'The Old City Center', minX: 0, maxX: 3000, minZ: 0, maxZ: 3000 },
  historicRuralEdge: { id: 'historicRuralEdge', name: 'The Historic & Rural Edge', minX: 0, maxX: 3000, minZ: 3000, maxZ: 7000 },
  industrialWorkingDistrict: { id: 'industrialWorkingDistrict', name: 'The Industrial Working District', minX: 3000, maxX: 6000, minZ: 0, maxZ: 3000 },
  miningForgeHub: { id: 'miningForgeHub', name: 'The Mining & Forge Hub', minX: 6000, maxX: 9000, minZ: 0, maxZ: 7000 },
  massiveTransitCorridor: { id: 'massiveTransitCorridor', name: 'The Massive Transit Corridor', minX: 3000, maxX: 6000, minZ: 3000, maxZ: 7000 },
  giantSouthernBorder: { id: 'giantSouthernBorder', name: 'The Giant Southern Border', minX: 0, maxX: 9000, minZ: 7000, maxZ: 9000 }
};
const ZONES = Object.values(ZONE_DEFINITIONS);
function zoneForPoint(x, z) { return ZONES.find(zone => x >= zone.minX && x <= zone.maxX && z >= zone.minZ && z <= zone.maxZ) || ZONE_DEFINITIONS.oldCityCenter; }

// --- Map-wise Prop Disguise Configuration and Scanning Foundation ---
const MAP_DISGUISE_PROPS = {
  'Old City Center': [
    "Barrel1", "Barrel2", "Barrel3", "Crate Lettuce", "Crate of Carrots", "Crate of Onions",
    "Crate of Potatoes", "Crate of Tomatoes", "Wooden Pallet", "1Fence", "1Grass", "1grassmix",
    "2Grass", "3Grass", "4Grass", "Bench1", "Bench2", "Broken_Cart", "cart", "Crate",
    "Pallet_Broken", "Path_Straight", "Rock_Path_Round_Wide", "Rock_Path_Square_Wide",
    "Small_table", "Stone_Walkway", "Table", "Tree_branches", "Wood_Log", "TreeStump"
  ]
};
MAP_DISGUISE_PROPS['oldCityCenter'] = MAP_DISGUISE_PROPS['Old City Center'];
MAP_DISGUISE_PROPS['The Old City Center'] = MAP_DISGUISE_PROPS['Old City Center'];

const RESOLVED_MAP_DISGUISE_PROPS = {};

function scanPublicGlbDirectory(publicDir = path.join(__dirname, 'public')) {
  const glbFiles = new Map();
  function walk(currentDir) {
    if (!fs.existsSync(currentDir)) return;
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (err) {
      console.error(`[PropDisguise] Failed to read directory ${currentDir}:`, err.message);
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.glb')) {
        const baseName = path.basename(entry.name, path.extname(entry.name)).toLowerCase();
        const relPath = path.relative(publicDir, fullPath).split(path.sep).join('/');
        if (!glbFiles.has(baseName) || !relPath.includes('/')) {
          glbFiles.set(baseName, relPath);
        }
      }
    }
  }
  walk(publicDir);
  return glbFiles;
}

function initMapDisguiseProps() {
  const glbFiles = scanPublicGlbDirectory();
  console.log(`[PropDisguise] Scanned public/ directory, indexed ${glbFiles.size} unique .glb models.`);

  for (const [mapKey, propList] of Object.entries(MAP_DISGUISE_PROPS)) {
    if (RESOLVED_MAP_DISGUISE_PROPS[mapKey]) continue;
    const resolved = [];
    const missing = [];

    for (const propName of propList) {
      const lower = propName.toLowerCase();
      if (glbFiles.has(lower)) {
        resolved.push({
          name: propName,
          modelPath: glbFiles.get(lower)
        });
      } else {
        missing.push(propName);
      }
    }

    if (missing.length > 0) {
      console.warn(`[PropDisguise] WARNING: Could not find matching .glb file for prop(s) on map "${mapKey}": ${missing.join(', ')}`);
    }

    RESOLVED_MAP_DISGUISE_PROPS[mapKey] = resolved;
  }

  if (RESOLVED_MAP_DISGUISE_PROPS['Old City Center']) {
    RESOLVED_MAP_DISGUISE_PROPS['oldCityCenter'] = RESOLVED_MAP_DISGUISE_PROPS['Old City Center'];
    RESOLVED_MAP_DISGUISE_PROPS['The Old City Center'] = RESOLVED_MAP_DISGUISE_PROPS['Old City Center'];
  }
  console.log(`[PropDisguise] Initialized map disguise props. "Old City Center" has ${RESOLVED_MAP_DISGUISE_PROPS['Old City Center']?.length || 0} active props.`);
}

initMapDisguiseProps();

function getDisguisePropsForMap(mapOrZoneId) {
  if (!mapOrZoneId) return RESOLVED_MAP_DISGUISE_PROPS['Old City Center'] || [];
  if (typeof mapOrZoneId === 'object') {
    return RESOLVED_MAP_DISGUISE_PROPS[mapOrZoneId.id] ||
           RESOLVED_MAP_DISGUISE_PROPS[mapOrZoneId.name] ||
           RESOLVED_MAP_DISGUISE_PROPS['Old City Center'] || [];
  }
  return RESOLVED_MAP_DISGUISE_PROPS[mapOrZoneId] ||
         RESOLVED_MAP_DISGUISE_PROPS['Old City Center'] || [];
}

const privateRooms = new Map();
const roomStates = new Map();

const LOBBY_AREA = { id: 'stagingLobby', name: 'Staging Ground', minX: 49800, maxX: 50200, minZ: 49800, maxZ: 50200 };
const GLOBAL_LOBBY_SECONDS = 15;
const INTERMISSION_SECONDS = 10;
const PRIVATE_TIME_LIMIT_OPTIONS = [180, 300, 600, 1200];
const GLOBAL_TIME_LIMIT_OPTIONS = [300, 600, 1200];
const DEFAULT_PRIVATE_TIME_LIMIT = 300;

const DEFAULT_HUNTER_FOG_DISTANCE = 550;
const DEFAULT_PROP_FOG_DISTANCE = 200;

const DAY_CYCLE_DURATION_MS = 120000;

function getRoomState(roomName) {
  return roomStates.get(roomName) || null;
}

function getRoomTimeOfDay(room) {
  const rs = (typeof room === 'string') ? roomStates.get(room) : room;
  if (!rs) return 0;
  if (!rs.dayCycleStartTime) rs.dayCycleStartTime = Date.now();
  const elapsed = (Date.now() - rs.dayCycleStartTime) % DAY_CYCLE_DURATION_MS;
  const progress = (elapsed < 0 ? elapsed + DAY_CYCLE_DURATION_MS : elapsed) / DAY_CYCLE_DURATION_MS;
  return progress;
}

function getTimeSyncPayload(room) {
  const rs = (typeof room === 'string') ? roomStates.get(room) : room;
  return {
    timeOfDay: getRoomTimeOfDay(rs),
    cycleDurationMs: DAY_CYCLE_DURATION_MS,
    serverTime: Date.now()
  };
}

function randomGlobalTimeLimit() {
  return GLOBAL_TIME_LIMIT_OPTIONS[Math.floor(Math.random() * GLOBAL_TIME_LIMIT_OPTIONS.length)];
}

function getOrCreateRoomState(roomName, zone, requestedTimeLimit, hostId) {
  if (roomStates.has(roomName)) return roomStates.get(roomName);

  const isPrivate = roomName.startsWith('private_');
  const durationSec = isPrivate
    ? (PRIVATE_TIME_LIMIT_OPTIONS.includes(requestedTimeLimit)
      ? requestedTimeLimit
      : DEFAULT_PRIVATE_TIME_LIMIT)
    : randomGlobalTimeLimit();

  const code = isPrivate ? roomName.slice('private_'.length) : null;
  const privateRoom = code ? privateRooms.get(code) : null;
  const hunterFogDistance = (privateRoom && privateRoom.hunterFogDistance) || DEFAULT_HUNTER_FOG_DISTANCE;
  const propFogDistance = (privateRoom && privateRoom.propFogDistance) || DEFAULT_PROP_FOG_DISTANCE;

  const rs = {
    state: 'waiting',
    timeLeft: isPrivate ? durationSec : GLOBAL_LOBBY_SECONDS,
    timeLimit: durationSec,
    originalDuration: durationSec,
    zoneId: zone.id,
    hostId: isPrivate ? hostId : null,
    resetTimeout: null,
    intermissionSeconds: INTERMISSION_SECONDS,
    hunterFogDistance,
    propFogDistance,
    dayCycleStartTime: Date.now()
  };
  roomStates.set(roomName, rs);
  return rs;
}

function roomPlayerCount(roomName) { return Object.values(players).filter(p => p.roomName === roomName).length; }
function lobbySpawn(index = 0) {
  const margin = 35;
  const spacing = 42;
  const columns = Math.max(1, Math.floor((LOBBY_AREA.maxX - LOBBY_AREA.minX - margin * 2) / spacing) + 1);
  const rows = Math.max(1, Math.floor((LOBBY_AREA.maxZ - LOBBY_AREA.minZ - margin * 2) / spacing) + 1);
  const slot = index % (columns * rows);
  return {
    x: LOBBY_AREA.minX + margin + (slot % columns) * spacing,
    z: LOBBY_AREA.minZ + margin + Math.floor(slot / columns) * spacing
  };
}
function resetPlayerHealState(player) {
  if (!player) return;
  player.lastDamagedAt = 0;
  player.lastAttackedAt = 0;
  player.isPropHealing = false;
  player.isPassiveHealing = false;
  player.healCooldownUntil = 0;
  player.healStartedAt = 0;
  player.healEndTime = 0;
}
function movePlayerToLobby(player, index) {
  const spawn = lobbySpawn(index); player.x = spawn.x; player.z = spawn.z; player.y = PLAYER_EYE_LEVEL;
  player.role = 'waiting'; player.alive = true; player.isProp = false; player.propId = null; player.disguise = null;
  player.health = PROP_MAX_HEALTH; player.hp = PROP_MAX_HEALTH; player.npcStrikes = 0; player.disguiseBrokenAt = 0;
  resetPlayerHealState(player);
}

function shufflePlayers(roomPlayers) {
  const shuffled = roomPlayers.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

function getRequiredHunterCount(playerCount) {
  if (playerCount <= 0) return 0;
  return Math.ceil(playerCount / 4);
}

function startRoom(roomName) {
  const rs = roomStates.get(roomName);
  if (!rs || rs.state !== 'waiting') return;

  const roomPlayers = Object.values(players).filter(player => player.roomName === roomName);
  if (roomName.startsWith('global_') && roomPlayers.length < 2) return;
  if (roomPlayers.length === 0) return;

  const zone = ZONE_DEFINITIONS[rs.zoneId] || ZONE_DEFINITIONS.oldCityCenter;
  const shuffled = shufflePlayers(roomPlayers);
  const hunterCount = getRequiredHunterCount(shuffled.length);
  const occupiedSpawns = [];

  shuffled.forEach((player, index) => {
    player.role = index < hunterCount ? 'hunter' : 'prop';
    player.alive = true;
    player.isProp = false;
    player.propId = null;
    player.disguise = null;
    player.health = player.role === 'hunter' ? HUNTER_MAX_HEALTH : PROP_MAX_HEALTH;
    player.hp = player.health;
    player.npcStrikes = 0;
    player.disguiseBrokenAt = 0;
    resetPlayerHealState(player);
    assignPlayerRoleWeapons(player, 'primary');

    const spawn = randomSpawnPoint(zone, occupiedSpawns);
    occupiedSpawns.push(spawn);
    player.x = spawn.x;
    player.z = spawn.z;
    player.y = PLAYER_EYE_LEVEL;
  });

  // Phase 1: hitscan shots resolve instantly, so there are no in-flight
  // bullets left to purge when a match starts.
  rs.timeLeft = rs.timeLimit;
  rs.originalDuration = rs.timeLimit;
  rs.state = 'playing';

  const disguiseProps = getDisguisePropsForMap(zone.id);

  io.to(roomName).emit('matchStarted', {
    players: getRoomPlayers(roomName),
    zone,
    disguiseProps,
    timeLeft: rs.timeLeft,
    timeLimit: rs.timeLimit,
    originalDuration: rs.originalDuration,
    state: rs.state,
    hunterFogDistance: rs.hunterFogDistance || DEFAULT_HUNTER_FOG_DISTANCE,
    propFogDistance: rs.propFogDistance || DEFAULT_PROP_FOG_DISTANCE,
    timeOfDay: getRoomTimeOfDay(rs),
    cycleDurationMs: DAY_CYCLE_DURATION_MS,
    serverTime: Date.now()
  });
  io.to(roomName).emit('timeSync', getTimeSyncPayload(rs));
  io.to(roomName).emit('disguiseProps', disguiseProps);
  io.to(roomName).emit('stateUpdate', buildStateUpdatePayload(roomName)); broadcastLeaderboard(roomName); broadcastTimeUpdate(roomName); sendRadarAfterStateChange();
}

function broadcastTimeUpdate(roomName) {
  const rs = roomStates.get(roomName);
  if (!rs) return;
  io.to(roomName).emit('timeUpdate', {
    timeLeft: rs.timeLeft,
    timeLimit: rs.timeLimit,
    originalDuration: rs.originalDuration,
    state: rs.state,
    intermissionSeconds: rs.intermissionSeconds || INTERMISSION_SECONDS
  });
}

function handleMatchEnd(roomName, winningTeam) {
  const rs = roomStates.get(roomName);
  if (!rs || rs.state === 'ended') return;
  rs.state = 'ended';

  if (rs.resetTimeout) { clearTimeout(rs.resetTimeout); rs.resetTimeout = null; }
  const leaderboard = getLeaderboard(roomName);
  io.to(roomName).emit('matchOver', { winner: winningTeam, leaderboard, intermissionSeconds: INTERMISSION_SECONDS });

  rs.resetTimeout = setTimeout(() => {
    resetRoom(roomName);
  }, INTERMISSION_SECONDS * 1000);
}

function checkWinConditions(roomName) {
  const rs = roomStates.get(roomName);
  if (!rs || rs.state !== 'playing') return;
  const roomPlayers = Object.values(players).filter(pl => pl.roomName === roomName);
  const aliveProps = roomPlayers.filter(pl => pl.role === 'prop' && pl.alive);
  const totalProps = roomPlayers.filter(pl => pl.role === 'prop');
  if (totalProps.length > 0 && aliveProps.length === 0) {
    handleMatchEnd(roomName, 'HUNTERS');
    return;
  }
}

function resetRoom(roomName) {
  const rs = roomStates.get(roomName);
  if (!rs) return;
  const zone = ZONE_DEFINITIONS[rs.zoneId] || ZONE_DEFINITIONS.oldCityCenter;
  let lobbyIndex = 0;
  for (const player of Object.values(players)) {
    if (player.roomName === roomName) movePlayerToLobby(player, lobbyIndex++);
  }
  if (roomName.startsWith('global_')) {
    rs.timeLimit = randomGlobalTimeLimit();
    rs.originalDuration = rs.timeLimit;
  }
  rs.timeLeft = roomName.startsWith('private_') ? rs.timeLimit : GLOBAL_LOBBY_SECONDS;
  rs.state = 'waiting';
  rs.resetTimeout = null;
  rs.intermissionSeconds = INTERMISSION_SECONDS;

  const disguiseProps = getDisguisePropsForMap(zone.id);

  io.to(roomName).emit('matchStarted', {
    players: getRoomPlayers(roomName),
    zone,
    disguiseProps,
    timeLeft: rs.timeLeft,
    timeLimit: rs.timeLimit,
    originalDuration: rs.originalDuration,
    state: rs.state,
    hunterFogDistance: rs.hunterFogDistance || DEFAULT_HUNTER_FOG_DISTANCE,
    propFogDistance: rs.propFogDistance || DEFAULT_PROP_FOG_DISTANCE,
    timeOfDay: getRoomTimeOfDay(rs),
    cycleDurationMs: DAY_CYCLE_DURATION_MS,
    serverTime: Date.now()
  });
  io.to(roomName).emit('timeSync', getTimeSyncPayload(rs));
  io.to(roomName).emit('disguiseProps', disguiseProps);
  io.to(roomName).emit('stateUpdate', buildStateUpdatePayload(roomName));
  broadcastLeaderboard(roomName);
  broadcastTimeUpdate(roomName);
  sendRadarAfterStateChange();
}

setInterval(function tickRoomTimers() {
  for (const [roomName, rs] of roomStates.entries()) {
    if (rs.state === 'waiting') {
      if (roomName.startsWith('private_')) continue;
      if (roomPlayerCount(roomName) < 2) {
        broadcastTimeUpdate(roomName);
        continue;
      }
      rs.timeLeft = Math.max(0, rs.timeLeft - 1);
      broadcastTimeUpdate(roomName);
      if (rs.timeLeft === 0) startRoom(roomName);
      continue;
    }
    if (rs.state !== 'playing') continue;
    rs.timeLeft -= 1;
    if (rs.timeLeft <= 0) {
      rs.timeLeft = 0; broadcastTimeUpdate(roomName);
      const aliveProps = Object.values(players).filter(pl => pl.roomName === roomName && pl.role === 'prop' && pl.alive);
      handleMatchEnd(roomName, aliveProps.length ? 'PROPS' : 'HUNTERS');
    } else broadcastTimeUpdate(roomName);
  }
}, 1000);

setInterval(function broadcastRoomTimeSync() {
  for (const [roomName, rs] of roomStates.entries()) {
    if (roomPlayerCount(roomName) > 0) {
      io.to(roomName).emit('timeSync', getTimeSyncPayload(rs));
    }
  }
}, 5000);

const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 4;

function generateRoomCode() {
  let code;
  do {
    code = '';
    for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
      code += ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)];
    }
  } while (privateRooms.has(code));
  return code;
}

// --- Network-safe player serialization ---
// Guarantees that EVERY player object sent over the socket carries a valid
// `equippedSkin` (and a `loadout` object whose `equippedSkin` is always a
// non-empty string). Older join paths / partially-initialized players could
// previously reach clients with `loadout` or `equippedSkin` missing, which
// crashed client code reading skin data (`.toLowerCase()` on undefined) and
// left the freshly joined player invisible.
const DEFAULT_SKIN_ID = (typeof DEFAULT_LOADOUT === 'object' && DEFAULT_LOADOUT && DEFAULT_LOADOUT.equippedSkin)
  ? DEFAULT_LOADOUT.equippedSkin
  : MALE_STARTER_ID;

function safeEquippedSkinId(player) {
  const fromLoadout = (player && player.loadout && typeof player.loadout === 'object')
    ? player.loadout.equippedSkin
    : undefined;
  const resolved = (typeof fromLoadout === 'string' && fromLoadout)
    ? fromLoadout
    : (typeof (player && player.equippedSkin) === 'string' && player.equippedSkin)
      ? player.equippedSkin
      : DEFAULT_SKIN_ID;
  const item = itemForId(resolved);
  return item ? item.id : (cleanItemId(resolved) || DEFAULT_SKIN_ID);
}

function publicPlayerPayload(player, id) {
  if (!player) return player;
  // Shallow copy so mutating the wire packet never touches the live player.
  const packet = Object.assign({}, player);
  if (id && !packet.id) packet.id = id;
  const equippedSkin = safeEquippedSkinId(player);
  packet.loadout = Object.assign(
    {},
    (player.loadout && typeof player.loadout === 'object') ? player.loadout : DEFAULT_LOADOUT,
    { equippedSkin }
  );
  // Top-level mirrors so client logic can always read it directly.
  packet.equippedSkin = equippedSkin;
  packet.skinId = equippedSkin;
  packet.username = player.username || player.displayName || 'Survivor';
  packet.role = player.role || 'waiting';
  packet.x = typeof player.x === 'number' ? player.x : 0;
  packet.y = typeof player.y === 'number' ? player.y : PLAYER_EYE_LEVEL;
  packet.z = typeof player.z === 'number' ? player.z : 0;
  packet.position = { x: packet.x, y: packet.y, z: packet.z };
  packet.rotation = (typeof player.rotation === 'number') ? player.rotation : ((typeof player.yaw === 'number') ? player.yaw : 0);
  packet.yaw = packet.rotation;
  packet.propType = player.propId || player.propType || null;
  packet.propId = player.propId || null;
  packet.isProp = !!player.isProp;
  packet.disguise = player.disguise || null;
  packet.currentDisguiseName = (player.disguise && player.disguise.propName) ? player.disguise.propName : (player.currentDisguiseName || null);
  packet.disguiseLoadToken = player.disguiseLoadToken || 0;

  const currentRole = (player.role === 'prop') ? 'prop' : 'hunter';
  const currentRoleLoadout = (player.equippedLoadout && player.equippedLoadout[currentRole]) || DEFAULT_EQUIPPED_LOADOUT[currentRole];
  const activeSlot = (player.activeWeaponSlot === 'secondary') ? 'secondary' : 'primary';
  const activeId = player.activeWeaponId || (currentRoleLoadout && currentRoleLoadout[activeSlot]) || DEFAULT_EQUIPPED_LOADOUT[currentRole][activeSlot];

  packet.equippedLoadout = player.equippedLoadout || cloneEquippedLoadout(DEFAULT_EQUIPPED_LOADOUT);
  packet.activeWeaponSlot = activeSlot;
  packet.activeWeaponId = activeId;
  packet.roleWeapons = player.roleWeapons || {
    primary: (currentRoleLoadout && currentRoleLoadout.primary) || DEFAULT_EQUIPPED_LOADOUT[currentRole].primary,
    secondary: (currentRoleLoadout && currentRoleLoadout.secondary) || DEFAULT_EQUIPPED_LOADOUT[currentRole].secondary
  };
  packet.equippedWeapon = activeId || (packet.loadout && (packet.loadout.primaryGun || packet.loadout.equippedWeapon)) || 'standardRifle';
  packet.alive = player.alive !== false;
  packet.isMoving = !!player.isMoving;

  const now = Date.now();
  const currentHealth = typeof player.health === 'number' ? player.health : (player.role === 'hunter' ? HUNTER_MAX_HEALTH : PROP_MAX_HEALTH);
  const roundedHealth = Math.round(currentHealth * 10) / 10;
  packet.health = roundedHealth;
  packet.hp = roundedHealth;
  packet.maxHp = player.role === 'hunter' ? HUNTER_MAX_HEALTH : PROP_MAX_HEALTH;
  packet.isHealing = player.role === 'prop' ? !!player.isPropHealing : !!player.isPassiveHealing;
  packet.isPropHealing = !!player.isPropHealing;
  packet.isPassiveHealing = !!player.isPassiveHealing;
  packet.healCooldownRemaining = (player.healCooldownUntil && player.healCooldownUntil > now)
    ? Math.max(0, Math.ceil((player.healCooldownUntil - now) / 1000))
    : 0;

  return packet;
}

function getRoomPlayers(roomName) {
  const roomPlayers = {};
  for (const [id, player] of Object.entries(players)) {
    if (player.roomName === roomName) {
      if (!player.id) player.id = id;
      roomPlayers[id] = publicPlayerPayload(player, id);
    }
  }
  return roomPlayers;
}

function serializeNPC(npc) {
  if (!npc) return null;
  return {
    id: npc.id,
    x: npc.x,
    y: npc.y,
    z: npc.z,
    speed: npc.speed,
    state: npc.state,
    targetId: npc.targetId,
    currentWaypoint: npc.currentWaypoint,
    waypoints: Array.isArray(npc.waypoints) ? npc.waypoints.map(wp => ({ x: wp.x, z: wp.z })) : [],
    health: npc.health,
    hitsTaken: npc.hitsTaken,
    maxHits: npc.maxHits,
    isLeashing: npc.isLeashing,
    lastAttackAt: npc.lastAttackAt,
    roomName: npcRooms.get(npc.id) || null
  };
}

function serializeNPCs() {
  const snapshot = {};
  for (const [id, npc] of Object.entries(npcs)) {
    snapshot[id] = serializeNPC(npc);
  }
  return snapshot;
}

function buildStateUpdatePayload(roomName) {
  const roomPlayers = getRoomPlayers(roomName);
  const payload = { players: roomPlayers, npcs: serializeNPCs(), lootDrops };
  for (const [id, pl] of Object.entries(roomPlayers)) {
    if (!payload[id]) payload[id] = pl;
  }
  return payload;
}

function zoneForRoomName(roomName) {
  if (!roomName) return ZONE_DEFINITIONS.oldCityCenter;
  if (roomName.startsWith('global_')) {
    return ZONE_DEFINITIONS[roomName.slice('global_'.length)] || ZONE_DEFINITIONS.oldCityCenter;
  }
  const code = roomName.startsWith('private_') ? roomName.slice('private_'.length) : roomName;
  const room = privateRooms.get(code);
  return (room && ZONE_DEFINITIONS[room.zoneId]) || ZONE_DEFINITIONS.oldCityCenter;
}

function reassignHostIfNeeded(roomName, departingSocketId) {
  if (!roomName || !roomName.startsWith('private_')) return false;
  const rs = roomStates.get(roomName);
  if (!rs || rs.hostId !== departingSocketId) return false;

  const remaining = Object.keys(players).filter(id => players[id].roomName === roomName);
  if (remaining.length === 0) {
    rs.hostId = null;
    return false;
  }

  const newHostId = remaining[0];
  rs.hostId = newHostId;
  if (players[newHostId]) players[newHostId].isHost = true;
  io.to(roomName).emit('hostChanged', { hostId: newHostId });
  return true;
}

function cleanupEmptyRoom(roomName) {
  const adapterRoom = io.sockets.adapter.rooms.get(roomName);
  if (adapterRoom && adapterRoom.size > 0) return;
  for (const [code, room] of privateRooms) {
    if (room.roomName === roomName) {
      privateRooms.delete(code);
      break;
    }
  }
  const rs = roomStates.get(roomName);
  if (rs) {
    if (rs.resetTimeout) clearTimeout(rs.resetTimeout);
    roomStates.delete(roomName);
  }
}

const PROP_MAX_HEALTH = 100;
const BULLET_DAMAGE = 35;
const HUNTER_MAX_HEALTH = 100;
const MELEE_RANGE = 50;
const MELEE_DAMAGE = 50;

const HUNTER_PASSIVE_HEAL_RATE = 6; // +6 HP/sec
const HUNTER_PASSIVE_HEAL_DELAY_MS = 2000; // 2000ms delay after taking damage or attacking
const PROP_ACTIVE_HEAL_RATE = 4; // +4 HP/sec
const PROP_ACTIVE_HEAL_DURATION_MS = 6000; // up to 6 seconds
const PROP_ACTIVE_HEAL_COOLDOWN_MS = 18000; // 18 seconds cooldown

const WEAPON_PROFILES = {
  primary: { name: 'Primary', damage: 25, ammo: 5, fireRateMs: 800 },
  secondary: { name: 'Secondary', damage: 12.5, ammo: 12, fireRateMs: 150 }
};

function getBulletDamage(weaponType) {
  return (WEAPON_PROFILES[weaponType] && WEAPON_PROFILES[weaponType].damage) || BULLET_DAMAGE;
}

const NPC_MAX_HITS = 8;
const NPC_MAX_STRIKES = 6;
const NPC_STRIKE_DAMAGE = 17;
const NPC_ATTACK_COOLDOWN_MS = 1000;
const NPC_ATTACK_RANGE = PLAYER_RADIUS + 15;
const NPC_AGGRO_RADIUS = 300;
const NPC_AGGRO_DROP_RADIUS = 360;
const NPC_LEASH_RADIUS = 400;
const NPC_CHASE_SPEED_MULT = 1.5;
const NPC_RESPAWN_MS = 10000;
const NPC_LOOT_VALUE = 25;
const NPC_KILL_SCORE = 50;
const GHOUL_MELEE_RADIUS = 45;        // melee cylinder around the 12x scaled ghoul (horizontal)
const GHOUL_MELEE_HEIGHT = 60;        // melee cylinder around the 12x scaled ghoul (vertical)
const GHOUL_MELEE_KILL_COINS = 25;    // coins paid when a prop's melee finishes a ghoul (score: 0)

const NPC_DEFINITIONS = {
  merchant1: {
    id: 'merchant1',
    type: 'ghoul',
    speed: 6,
    waypoints: [{ x: 2645, z: 2537 }, { x: 2645, z: 2800 }],
    startWaypoint: 1
  }
};

function createNPC(def) {
  const speed = typeof def.speed === 'number' ? def.speed : 6;
  return {
    id: def.id,
    type: def.type || 'ghoul',
    x: def.waypoints[0].x,
    y: 0,
    z: def.waypoints[0].z,
    speed,
    waypoints: (def.waypoints || []).map(wp => ({ x: wp.x, z: wp.z })),
    currentWaypoint: typeof def.startWaypoint === 'number' ? def.startWaypoint : 1,
    maxHits: NPC_MAX_HITS,
    hitsTaken: 0,
    health: 100,
    state: 'patrolling',
    targetId: null,
    lastAttackAt: 0,
    isLeashing: false
  };
}

let npcs = {};
for (const def of Object.values(NPC_DEFINITIONS)) {
  npcs[def.id] = createNPC(def);
}

const npcRecoveryTimers = new Map();
const npcRooms = new Map();

function clearNPCRecoveryTimer(npcId) {
  if (npcRecoveryTimers.has(npcId)) {
    clearTimeout(npcRecoveryTimers.get(npcId));
    npcRecoveryTimers.delete(npcId);
  }
}

function scheduleNPCRecovery(npcId, fn, delayMs) {
  clearNPCRecoveryTimer(npcId);
  npcRecoveryTimers.set(npcId, setTimeout(() => {
    npcRecoveryTimers.delete(npcId);
    fn();
  }, delayMs));
}

const npcRespawnTimers = new Map();

function syncNPCHealthFromHits(npc) {
  const max = npc.maxHits || NPC_MAX_HITS;
  npc.health = Math.max(0, Math.round((1 - npc.hitsTaken / max) * 100));
}

function registerNPCHit(npc) {
  if (typeof npc.hitsTaken !== 'number') npc.hitsTaken = 0;
  if (typeof npc.maxHits !== 'number') npc.maxHits = NPC_MAX_HITS;
  npc.hitsTaken += 1;
  syncNPCHealthFromHits(npc);
  return npc.hitsTaken >= npc.maxHits;
}

function killNPC(npcId, npc, roomName, killerId, options = {}) {
  // options.scoreAward overrides the default NPC_KILL_SCORE payout: a prop's
  // melee kill on a ghoul pays 0 score (coins only), shots/knives still pay full.
  const scoreAward = typeof options.scoreAward === 'number' ? options.scoreAward : NPC_KILL_SCORE;
  const killer = killerId ? players[killerId] : null;
  if (killer && scoreAward > 0) {
    killer.score = (killer.score || 0) + scoreAward;
  }

  const engagedRoom = roomName || npcRooms.get(npcId) || null;
  const lId = 'loot_' + lootIdCounter++;
  lootDrops[lId] = { id: lId, x: npc.x, y: 12, z: npc.z, value: NPC_LOOT_VALUE, roomName: engagedRoom };

  if (engagedRoom) {
    io.to(engagedRoom).emit('npcDied', { npcId: npc.id, x: npc.x, z: npc.z, killerId: killerId || null });
  }

  delete npcs[npcId];
  clearNPCRecoveryTimer(npcId);
  npcRooms.delete(npcId);

  const def = NPC_DEFINITIONS[npcId] || { id: npcId, speed: npc.speed, waypoints: npc.waypoints, startWaypoint: 1 };
  if (npcRespawnTimers.has(npcId)) clearTimeout(npcRespawnTimers.get(npcId));
  npcRespawnTimers.set(npcId, setTimeout(() => {
    npcRespawnTimers.delete(npcId);
    npcs[npcId] = createNPC(def);
  }, NPC_RESPAWN_MS));
}

const players = {};
const wallets = {};
let lootDrops = {};
let lootIdCounter = 0;

function defaultWallet() {
  // Free weapon kit + the male starter fallback (exactly one starter).
  const inventory = normalizeInventory(null, MALE_STARTER_ID);
  return {
    coins: 0,
    inventory,
    loadout: Object.assign({}, DEFAULT_LOADOUT),
    equippedLoadout: cloneEquippedLoadout(DEFAULT_EQUIPPED_LOADOUT),
    equippedSkin: DEFAULT_LOADOUT.equippedSkin,
    gender: null,
    genderLocked: false
  };
}

function getWallet(socketId) {
  if (!wallets[socketId]) wallets[socketId] = defaultWallet();
  return wallets[socketId];
}

function applyWalletToPlayer(player, socketId) {
  const w = getWallet(socketId);
  player.coins = w.coins;
  // If player or wallet carries an active non-starter equippedSkin, preserve it across wallet refresh!
  const currentSkin = (player && (player.equippedSkin || (player.loadout && player.loadout.equippedSkin)))
    || (w && (w.equippedSkin || (w.loadout && w.loadout.equippedSkin)));
  if (currentSkin && STORE_ITEMS[currentSkin] && STORE_ITEMS[currentSkin].type === 'skin' && currentSkin !== 'default') {
    if (!w.inventory.includes(currentSkin)) w.inventory.push(currentSkin);
    if (!w.loadout) w.loadout = Object.assign({}, DEFAULT_LOADOUT);
    w.loadout.equippedSkin = currentSkin;
    w.equippedSkin = currentSkin;
  }
  player.inventory = normalizeInventory(w); // wallet object → keeps a single starter
  // 4-slot loadout travels with the player object
  player.equippedLoadout = normalizeEquippedLoadout(w.equippedLoadout, player.inventory, w.loadout);
  player.loadout = normalizeLoadout(w.loadout, player.inventory, player.equippedSkin);
  player.loadout.primaryGun = player.equippedLoadout.hunter.primary;
  player.loadout.secondaryGun = player.equippedLoadout.hunter.secondary;
  player.loadout.primaryKnife = player.equippedLoadout.prop.primary;
  player.loadout.secondaryKnife = player.equippedLoadout.prop.secondary;
  player.equippedSkin = player.loadout.equippedSkin; // legacy mirror for old client code
  player.isRegistered = w.isRegistered || false;
  player.username = w.username || null;
  player.displayName = player.isRegistered ? player.username : guestDisplayName(player.playerId);
  player.gender = w.gender || null;
  player.genderLocked = !!w.genderLocked;

  if (player.role === 'hunter' || player.role === 'prop') {
    assignPlayerRoleWeapons(player, player.activeWeaponSlot || 'primary');
  } else {
    player.activeWeaponSlot = player.activeWeaponSlot || 'primary';
    player.activeWeaponId = player.equippedLoadout.hunter.primary;
  }
}

function syncWalletFromPlayer(player, socketId) {
  const currentSkin = player.equippedSkin || (player.loadout && player.loadout.equippedSkin);
  const inventory = normalizeInventory(player); // player object → keeps a single starter
  if (currentSkin && STORE_ITEMS[currentSkin] && !inventory.includes(currentSkin)) {
    inventory.push(currentSkin);
  }
  const equippedLoadout = normalizeEquippedLoadout(player.equippedLoadout, inventory, player.loadout);
  const loadout = normalizeLoadout(player.loadout, inventory, currentSkin);
  loadout.primaryGun = equippedLoadout.hunter.primary;
  loadout.secondaryGun = equippedLoadout.hunter.secondary;
  loadout.primaryKnife = equippedLoadout.prop.primary;
  loadout.secondaryKnife = equippedLoadout.prop.secondary;
  wallets[socketId] = {
    coins: player.coins || 0,
    inventory,
    loadout,
    equippedLoadout,
    equippedSkin: loadout.equippedSkin,
    isRegistered: player.isRegistered || false,
    username: player.username || null,
    displayName: player.displayName || guestDisplayName(player.playerId),
    gender: player.gender || null,
    genderLocked: !!player.genderLocked
  };
}

// Snapshot of a wallet-ish object (live player OR in-memory wallet) in the
// shape the client expects for buyResult / equipResult payloads.
function walletPayloadFields(target) {
  const inventory = normalizeInventory(target); // target object → keeps a single starter
  const equippedLoadout = normalizeEquippedLoadout(target && target.equippedLoadout, inventory, target && target.loadout);
  const loadout = normalizeLoadout(target && target.loadout, inventory, target && target.equippedSkin);
  loadout.primaryGun = equippedLoadout.hunter.primary;
  loadout.secondaryGun = equippedLoadout.hunter.secondary;
  loadout.primaryKnife = equippedLoadout.prop.primary;
  loadout.secondaryKnife = equippedLoadout.prop.secondary;
  const coins = (target && target.coins) || 0;
  const ownedSkins = inventory.filter(id => STORE_ITEMS[id] && STORE_ITEMS[id].type === 'skin');
  const ownedWeapons = inventory.filter(id => STORE_ITEMS[id] && STORE_ITEMS[id].type !== 'skin');
  return {
    coins,
    inventory,
    ownedSkins,
    ownedWeapons,
    ownedItems: inventory,
    loadout,
    equippedLoadout,
    equippedSkin: loadout.equippedSkin,
    equippedItems: loadout,
    gender: (target && target.gender) || null,
    genderLocked: !!(target && target.genderLocked)
  };
}

// Applies a freshly-read parsed wallet onto a live target (player or wallet).
function applyParsedWallet(target, parsed) {
  target.coins = parsed.coins;
  target.inventory = parsed.inventory.slice();
  target.loadout = Object.assign({}, parsed.loadout);
  target.equippedLoadout = cloneEquippedLoadout(parsed.equippedLoadout);
  target.equippedSkin = parsed.loadout.equippedSkin;
  if (parsed.gender) target.gender = parsed.gender;
  if (typeof parsed.genderLocked === 'boolean') target.genderLocked = parsed.genderLocked;
}

const PROP_COLORS = ['#8B5A2B', '#6b7280', '#a0522d', '#5b7553', '#7a5c3e'];
const PROP_COUNT = 0;
const PROP_MIN_SIZE = 30;
const PROP_MAX_SIZE = 60;
const PROP_EDGE_PADDING = 200;

function generateProps(zone = ZONE_DEFINITIONS.oldCityCenter) {
  const generated = [];
  for (let i = 0; i < PROP_COUNT; i++) {
    const width = PROP_MIN_SIZE + Math.random() * (PROP_MAX_SIZE - PROP_MIN_SIZE);
    const height = PROP_MIN_SIZE + Math.random() * (PROP_MAX_SIZE - PROP_MIN_SIZE);
    let x, y;
    let attempts = 0;
    const maxAttempts = 50;
    do {
      x = zone.minX + PROP_EDGE_PADDING + Math.random() * Math.max(1, zone.maxX - zone.minX - PROP_EDGE_PADDING * 2 - width);
      y = zone.minZ + PROP_EDGE_PADDING + Math.random() * Math.max(1, zone.maxZ - zone.minZ - PROP_EDGE_PADDING * 2 - height);
      attempts++;
    } while (attempts < maxAttempts && map.some(obj =>
      x < obj.x + obj.width + 20 &&
      x + width + 20 > obj.x &&
      y < obj.y + obj.height + 20 &&
      y + height + 20 > obj.y
    ));

    generated.push({
      id: `prop${i + 1}`,
      x,
      y,
      width,
      height,
      color: PROP_COLORS[Math.floor(Math.random() * PROP_COLORS.length)]
    });
  }
  return generated;
}

const BASE_LAYOUT = [
  { x: 1000, y: 1000, width: 1, height: 1, type: 'model', modelPath: 'oldCityCenterMap.glb' }
];

const map = [];
map.push(...BASE_LAYOUT.filter((obj) => obj.type !== 'model'));

function checkCollision(x, y, radius, objects) {
  for (const obj of objects) {
    const closestX = Math.max(obj.x, Math.min(x, obj.x + obj.width));
    const closestY = Math.max(obj.y, Math.min(y, obj.y + obj.height));
    const distanceX = x - closestX;
    const distanceY = y - closestY;
    const distanceSquared = distanceX * distanceX + distanceY * distanceY;
    if (distanceSquared < radius * radius) {
      return true;
    }
  }
  return false;
}

function getValidSpawnPosition(zone = ZONE_DEFINITIONS.oldCityCenter, occupied = []) {
  const edgePadding = Math.min(150, Math.max(PLAYER_RADIUS + 5, (zone.maxX - zone.minX) / 4));
  const minX = zone.minX + edgePadding;
  const maxX = zone.maxX - edgePadding;
  const minZ = zone.minZ + edgePadding;
  const maxZ = zone.maxZ - edgePadding;
  const spawnRadius = PLAYER_RADIUS + 10;
  const minPlayerSeparation = PLAYER_RADIUS * 3;

  const isValid = (x, z, enforceSeparation = true) => {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
    if (x < zone.minX + PLAYER_RADIUS || x > zone.maxX - PLAYER_RADIUS) return false;
    if (z < zone.minZ + PLAYER_RADIUS || z > zone.maxZ - PLAYER_RADIUS) return false;
    if (checkCollision(x, z, spawnRadius, map)) return false;
    if (enforceSeparation && occupied.some(point => Math.hypot(point.x - x, point.z - z) < minPlayerSeparation)) return false;
    return true;
  };

  for (let attempt = 0; attempt < 200; attempt++) {
    const x = minX + Math.random() * Math.max(1, maxX - minX);
    const z = minZ + Math.random() * Math.max(1, maxZ - minZ);
    if (isValid(x, z)) return { x, z };
  }

  const step = Math.max(PLAYER_RADIUS * 2 + 10, 40);
  for (let z = zone.minZ + edgePadding; z <= zone.maxZ - edgePadding; z += step) {
    for (let x = zone.minX + edgePadding; x <= zone.maxX - edgePadding; x += step) {
      if (isValid(x, z)) return { x, z };
    }
  }

  for (let z = zone.minZ + PLAYER_RADIUS + 5; z <= zone.maxZ - PLAYER_RADIUS - 5; z += step) {
    for (let x = zone.minX + PLAYER_RADIUS + 5; x <= zone.maxX - PLAYER_RADIUS - 5; x += step) {
      if (isValid(x, z, false)) return { x, z };
    }
  }

  return {
    x: Math.max(zone.minX + PLAYER_RADIUS, Math.min(zone.maxX - PLAYER_RADIUS, (zone.minX + zone.maxX) / 2)),
    z: Math.max(zone.minZ + PLAYER_RADIUS, Math.min(zone.maxZ - PLAYER_RADIUS, (zone.minZ + zone.maxZ) / 2))
  };
}

function constrainPosition(x, z, objects, zone = ZONE_DEFINITIONS.oldCityCenter) {
  const minX = zone.minX + PLAYER_RADIUS;
  const maxX = zone.maxX - PLAYER_RADIUS;
  const minZ = zone.minZ + PLAYER_RADIUS;
  const maxZ = zone.maxZ - PLAYER_RADIUS;

  let newX = Math.max(minX, Math.min(maxX, x));
  let newZ = Math.max(minZ, Math.min(maxZ, z));

  for (const obj of objects) {
    const left = obj.x;
    const right = obj.x + obj.width;
    const top = obj.y;
    const bottom = obj.y + obj.height;

    if (newX > left && newX < right && newZ > top && newZ < bottom) {
      const distLeft = newX - left;
      const distRight = right - newX;
      const distTop = newZ - top;
      const distBottom = bottom - newZ;
      const minDist = Math.min(distLeft, distRight, distTop, distBottom);

      if (minDist === distLeft) newX = left - PLAYER_RADIUS;
      else if (minDist === distRight) newX = right + PLAYER_RADIUS;
      else if (minDist === distTop) newZ = top - PLAYER_RADIUS;
      else newZ = bottom + PLAYER_RADIUS;

      continue;
    }

    const closestX = Math.max(left, Math.min(newX, right));
    const closestZ = Math.max(top, Math.min(newZ, bottom));
    const distanceX = newX - closestX;
    const distanceZ = newZ - closestZ;
    const distanceSquared = distanceX * distanceX + distanceZ * distanceZ;

    if (distanceSquared < PLAYER_RADIUS * PLAYER_RADIUS) {
      const distance = Math.sqrt(distanceSquared) || 0.001;
      const overlap = PLAYER_RADIUS - distance;

      if (distance < PLAYER_RADIUS) {
        newX += (distanceX / distance) * overlap;
        newZ += (distanceZ / distance) * overlap;
      }
    }
  }

  newX = Math.max(minX, Math.min(maxX, newX));
  newZ = Math.max(minZ, Math.min(maxZ, newZ));

  return { x: newX, z: newZ };
}

const propsByZone = {};
function getPropsForZone(zoneId) {
  if (!propsByZone[zoneId]) {
    propsByZone[zoneId] = generateProps(ZONE_DEFINITIONS[zoneId]);
  }
  return propsByZone[zoneId];
}

function randomSpawnPoint(zone = ZONE_DEFINITIONS.oldCityCenter, occupied = []) {
  return getValidSpawnPosition(zone, occupied);
}

function getLeaderboard(roomName) {
  return Object.entries(players)
    .filter(([, player]) => player.roomName === roomName)
    .map(([id, player]) => ({
      id,
      name: player.displayName || accountDisplayName(player, player.playerId),
      displayName: player.displayName || accountDisplayName(player, player.playerId),
      score: player.score || 0,
      role: player.role,
      alive: player.alive
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, LEADERBOARD_SIZE);
}

function broadcastLeaderboard(roomName) {
  io.to(roomName).emit('leaderboardUpdate', getLeaderboard(roomName));
}

function isWithinRadarRange(observer, target) {
  return Boolean(
    observer &&
    target &&
    target.alive &&
    Math.hypot(observer.x - target.x, observer.z - target.z) <= RADAR_RANGE
  );
}

function buildRadarData(observerId) {
  const observer = players[observerId];
  if (!observer || !observer.alive) {
    return { realtime: [] };
  }

  const realtime = [];
  for (const [id, target] of Object.entries(players)) {
    if (id === observerId) continue;
    if (!target.alive) continue;
    if (target.roomName !== observer.roomName) continue;
    if (!isWithinRadarRange(observer, target)) continue;

    if (observer.role === 'hunter') {
      if (target.role === 'hunter') {
        realtime.push({ id, x: target.x, y: target.z, type: 'teammate' });
      }
      if (target.role === 'prop' && !target.isProp) {
        realtime.push({ id, x: target.x, y: target.z, type: 'enemy' });
      }
    }
    if (observer.role === 'prop') {
      if (target.role === 'hunter') {
        realtime.push({ id, x: target.x, y: target.z, type: 'enemy' });
      }
      if (target.role === 'prop') {
        realtime.push({ id, x: target.x, y: target.z, type: 'friendly' });
      }
    }
  }
  return { realtime };
}

function emitRadarData(socket) {
  if (!players[socket.id]) return;
  socket.emit('radarData', buildRadarData(socket.id));
}

function broadcastRealtimeRadar() {
  for (const socket of io.sockets.sockets.values()) {
    emitRadarData(socket);
  }
}

function sendRadarAfterStateChange() {
  broadcastRealtimeRadar();
}

function getLateJoinerRole(roomName) {
  const roomPlayers = Object.values(players).filter(p => p.roomName === roomName);
  const totalPlayers = roomPlayers.length + 1;
  const requiredHunters = getRequiredHunterCount(totalPlayers);
  const currentAliveHunters = roomPlayers.filter(p => p.role === 'hunter' && p.alive).length;
  if (currentAliveHunters < requiredHunters) {
    return 'hunter';
  }
  return 'prop';
}

function authenticateSocketWithAccount(socket, account, sessionToken) {
  const walletData = parseWalletDoc(account);
  const sanitizedProp = sanitizePropEquippedLoadout(account.equippedLoadout, account.loadout);
  // Backward compatibility and loadout sanitization: save updated loadout to MongoDB
  if (dbPlayers && (sanitizedProp || !account.equippedLoadout || !account.equippedLoadout.hunter || !account.equippedLoadout.prop)) {
    dbPlayers.updateOne({ _id: account._id }, {
      $set: {
        equippedLoadout: walletData.equippedLoadout,
        'loadout.primaryKnife': walletData.loadout.primaryKnife,
        'loadout.secondaryKnife': walletData.loadout.secondaryKnife
      }
    }).catch(() => {});
  }
  wallets[socket.id] = walletData;
  wallets[socket.id].playerId = account._id;
  wallets[socket.id].username = account.username;
  wallets[socket.id].isRegistered = true;
  wallets[socket.id].displayName = account.username;
  if (account.gender) wallets[socket.id].gender = account.gender;
  if (account.genderLocked !== undefined) wallets[socket.id].genderLocked = !!account.genderLocked;

  socket.authenticated = true;
  socket.authUsername = account.username;
  socket.authPlayerId = account._id;

  if (players[socket.id]) {
    players[socket.id].playerId = account._id;
    players[socket.id].username = account.username;
    players[socket.id].isRegistered = true;
    players[socket.id].displayName = account.username;
    if (account.gender) players[socket.id].gender = account.gender;
    if (account.genderLocked !== undefined) players[socket.id].genderLocked = !!account.genderLocked;
    applyWalletToPlayer(players[socket.id], socket.id);
    emitWallet(socket, players[socket.id]);
    if (players[socket.id].roomName) {
      io.to(players[socket.id].roomName).emit('stateUpdate', buildStateUpdatePayload(players[socket.id].roomName));
      broadcastLeaderboard(players[socket.id].roomName);
    }
  } else {
    emitWallet(socket, wallets[socket.id]);
  }

  socket.emit('tokenLoginResult', {
    ok: true,
    playerId: account._id,
    username: account.username,
    sessionToken: account.sessionToken || sessionToken,
    isRegistered: true,
    displayName: account.username,
    gender: account.gender || walletData.gender || null,
    genderLocked: typeof account.genderLocked === 'boolean' ? account.genderLocked : walletData.genderLocked,
    coins: walletData.coins,
    inventory: walletData.inventory,
    ownedSkins: walletData.ownedSkins,
    ownedWeapons: walletData.ownedWeapons,
    loadout: walletData.loadout,
    equippedLoadout: walletData.equippedLoadout,
    equippedSkin: walletData.equippedSkin
  });
}

io.on('connection', async (socket) => {
  const hsAuth = socket.handshake && socket.handshake.auth;
  const hsUsername = hsAuth && typeof hsAuth.username === 'string' ? hsAuth.username.trim() : '';
  const hsToken = hsAuth && typeof hsAuth.sessionToken === 'string' ? hsAuth.sessionToken.trim() : '';

  let authenticated = false;
  if (hsUsername && hsToken && hsToken.length >= 16 && dbPlayers) {
    try {
      const account = await dbPlayers.findOne({
        username: { $regex: new RegExp('^' + hsUsername.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') },
        sessionToken: hsToken
      });
      if (account) {
        authenticateSocketWithAccount(socket, account, hsToken);
        authenticated = true;
      } else {
        socket.emit('tokenLoginResult', { ok: false, valid: false, message: 'Session expired or invalid.' });
      }
    } catch (err) {
      console.error('Handshake auth lookup error:', err);
    }
  }

  if (!authenticated) {
    const guestWallet = defaultWallet();
    wallets[socket.id] = guestWallet;
    emitWallet(socket, guestWallet);
  }

  socket.on('requestWallet', async (playerId) => {
    const effectivePlayerId = (socket.authenticated && socket.authPlayerId) ? socket.authPlayerId : playerId;
    if (!effectivePlayerId) return;
    try {
      let walletData;
      const isAuth = !!(socket.authenticated && socket.authPlayerId === effectivePlayerId);
      if (dbPlayers) {
        let doc = await dbPlayers.findOne({ _id: effectivePlayerId });
        if (doc && doc.isRegistered && !isAuth) {
          // Do not leak registered account data to an unauthenticated socket
          walletData = defaultWallet();
          walletData.playerId = effectivePlayerId;
        } else {
          if (!doc) {
            const liveSkin = players[socket.id] && safeEquippedSkinId(players[socket.id]);
            const hasExplicitSkin = liveSkin && STORE_ITEMS[liveSkin] && STORE_ITEMS[liveSkin].type === 'skin';
            const defaultDoc = buildDefaultPlayerDoc(effectivePlayerId, hasExplicitSkin ? liveSkin : null, hasExplicitSkin);
            await dbPlayers.insertOne(defaultDoc).catch(() => { });
            doc = defaultDoc;
          }
          walletData = parseWalletDoc(doc);
          if (players[socket.id] && isAuth) {
            const liveSkin = safeEquippedSkinId(players[socket.id]);
            if (liveSkin && STORE_ITEMS[liveSkin] && !STARTER_SKIN_IDS.includes(liveSkin)) {
              if (!walletData.inventory.includes(liveSkin)) walletData.inventory.push(liveSkin);
              if (!walletData.loadout) walletData.loadout = Object.assign({}, DEFAULT_LOADOUT);
              walletData.loadout.equippedSkin = liveSkin;
              walletData.equippedSkin = liveSkin;
            }
          }
          // Lazy migration: legacy docs (coins + inventory + top-level
          // equippedSkin) are upgraded to the full loadout schema on first read.
          if (!doc.loadout || !Array.isArray(doc.inventory) || doc.inventory.length !== walletData.inventory.length) {
            if (isAuth || !doc.isRegistered) {
              await persistNormalizedWallet(playerId, walletData);
            }
          }
        }
      } else {
        walletData = defaultWallet();
        if (players[socket.id] && isAuth) {
          const liveSkin = safeEquippedSkinId(players[socket.id]);
          if (liveSkin && STORE_ITEMS[liveSkin] && !STARTER_SKIN_IDS.includes(liveSkin)) {
            if (!walletData.inventory.includes(liveSkin)) walletData.inventory.push(liveSkin);
            if (!walletData.loadout) walletData.loadout = Object.assign({}, DEFAULT_LOADOUT);
            walletData.loadout.equippedSkin = liveSkin;
            walletData.equippedSkin = liveSkin;
          }
        }
      }
      wallets[socket.id] = walletData;
      wallets[socket.id].playerId = playerId;
      wallets[socket.id].displayName = accountDisplayName(walletData, playerId);
      // If this socket is already in a match, refresh the live player object
      // as well (keeps coins/loadout consistent across sessions/tabs).
      if (players[socket.id]) {
        players[socket.id].playerId = playerId;
        applyWalletToPlayer(players[socket.id], socket.id);
        emitWallet(socket, players[socket.id]);
        if (players[socket.id].roomName) {
          io.to(players[socket.id].roomName).emit('stateUpdate', buildStateUpdatePayload(players[socket.id].roomName));
        }
      } else {
        emitWallet(socket, wallets[socket.id]);
      }
    } catch (e) {
    }
  });

  socket.on('registerAccount', async (payload) => {
    const username = payload && typeof payload.username === 'string' ? payload.username.trim() : '';
    const password = payload && typeof payload.password === 'string' ? payload.password : '';
    const playerId = payload && typeof payload.playerId === 'string' && payload.playerId.trim()
      ? payload.playerId.trim()
      : (players[socket.id] && players[socket.id].playerId);

    if (!dbPlayers) {
      socket.emit('registerResult', { ok: false, message: 'Database unavailable.' });
      return;
    }
    if (!playerId) {
      socket.emit('registerResult', { ok: false, message: 'Missing player id.' });
      return;
    }
    if (!username || !password) {
      socket.emit('registerResult', { ok: false, message: 'Username and password are required.' });
      return;
    }

    try {
      const taken = await dbPlayers.findOne({
        username: { $regex: new RegExp('^' + username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') }
      });
      if (taken) {
        socket.emit('registerResult', { ok: false, message: 'Username already taken.' });
        return;
      }

      const existingDoc = await dbPlayers.findOne({ _id: playerId });
      let registerGender = (existingDoc && existingDoc.gender) || null;
      let registerLocked = existingDoc ? !!existingDoc.genderLocked : false;

      if (!registerGender) {
        const payloadGender = (payload && (payload.gender || payload.starterGender));
        if (payloadGender === 'male' || payloadGender === 'female') {
          registerGender = payloadGender;
          registerLocked = true;
        } else {
          const res = resolveStarterId(payload);
          if (res === FEMALE_STARTER_ID) { registerGender = 'female'; registerLocked = true; }
          else if (res === MALE_STARTER_ID) { registerGender = 'male'; registerLocked = true; }
        }
      }
      const chosenStarterForRegister = registerGender === 'female' ? FEMALE_STARTER_ID : MALE_STARTER_ID;
      const sessionToken = crypto.randomBytes(32).toString('hex');
      const updateSet = { username, password, isRegistered: true, sessionToken };
      if (!existingDoc || !existingDoc.genderLocked) {
        if (registerGender) {
          updateSet.gender = registerGender;
          updateSet.genderLocked = true;
          registerLocked = true;
        }
      }

      await dbPlayers.updateOne(
        { _id: playerId },
        {
          $set: updateSet,
          $setOnInsert: {
            coins: 0,
            inventory: Array.from(new Set([...DEFAULT_INVENTORY, chosenStarterForRegister])),
            loadout: {
              equippedSkin: chosenStarterForRegister,
              primaryGun: DEFAULT_LOADOUT.primaryGun,
              secondaryGun: DEFAULT_LOADOUT.secondaryGun,
              primaryKnife: DEFAULT_LOADOUT.primaryKnife,
              secondaryKnife: DEFAULT_LOADOUT.secondaryKnife
            },
            equippedLoadout: cloneEquippedLoadout(DEFAULT_EQUIPPED_LOADOUT),
            equippedSkin: chosenStarterForRegister,
            gender: registerGender,
            genderLocked: registerLocked
          }
        },
        { upsert: true }
      );
      // Ensure the chosen starter is in inventory and equipped even if account already existed
      await dbPlayers.updateOne(
        { _id: playerId },
        {
          $addToSet: { inventory: chosenStarterForRegister }
        }
      ).catch(() => { });

      socket.authenticated = true;
      socket.authUsername = username;
      socket.authPlayerId = playerId;

      if (players[socket.id]) {
        players[socket.id].username = username;
        players[socket.id].isRegistered = true;
        players[socket.id].displayName = username;
        players[socket.id].playerId = playerId;
        if (registerGender) players[socket.id].gender = registerGender;
        players[socket.id].genderLocked = registerLocked;
        if (players[socket.id].roomName) {
          io.to(players[socket.id].roomName).emit('stateUpdate', buildStateUpdatePayload(players[socket.id].roomName));
          broadcastLeaderboard(players[socket.id].roomName);
        }
      }
      if (wallets[socket.id]) {
        wallets[socket.id].username = username;
        wallets[socket.id].isRegistered = true;
        wallets[socket.id].displayName = username;
        wallets[socket.id].playerId = playerId;
        if (registerGender) wallets[socket.id].gender = registerGender;
        wallets[socket.id].genderLocked = registerLocked;
      }

      const freshDoc = await dbPlayers.findOne({ _id: playerId });
      const freshWallet = parseWalletDoc(freshDoc);
      wallets[socket.id] = Object.assign(wallets[socket.id] || {}, freshWallet);

      socket.emit('registerResult', {
        ok: true,
        username,
        sessionToken,
        isRegistered: true,
        displayName: username,
        playerId,
        gender: registerGender,
        genderLocked: registerLocked,
        coins: freshWallet.coins,
        inventory: freshWallet.inventory,
        ownedSkins: freshWallet.ownedSkins,
        ownedWeapons: freshWallet.ownedWeapons,
        loadout: freshWallet.loadout,
        equippedLoadout: freshWallet.equippedLoadout,
        equippedSkin: freshWallet.equippedSkin
      });
      emitWallet(socket, wallets[socket.id]);
    } catch (e) {
      socket.emit('registerResult', { ok: false, message: 'Registration failed.' });
    }
  });

  socket.on('loginAccount', async (payload) => {
    const username = payload && typeof payload.username === 'string' ? payload.username.trim() : '';
    const password = payload && typeof payload.password === 'string' ? payload.password : '';

    if (!dbPlayers) {
      socket.emit('loginResult', { ok: false, message: 'Database unavailable.' });
      return;
    }
    if (!username || !password) {
      socket.emit('loginResult', { ok: false, message: 'Username and password are required.' });
      return;
    }

    try {
      const account = await dbPlayers.findOne({
        username: { $regex: new RegExp('^' + username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') }
      });
      if (!account || account.password !== password) {
        socket.emit('loginResult', { ok: false, message: 'Invalid username or password.' });
        return;
      }

      const sessionToken = crypto.randomBytes(32).toString('hex');
      await dbPlayers.updateOne({ _id: account._id }, { $set: { sessionToken } });
      account.sessionToken = sessionToken;

      const walletData = parseWalletDoc(account);
      const sanitizedProp = sanitizePropEquippedLoadout(account.equippedLoadout, account.loadout);
      // Backward compatibility and loadout sanitization: save updated loadout to MongoDB
      if (dbPlayers && (sanitizedProp || !account.equippedLoadout || !account.equippedLoadout.hunter || !account.equippedLoadout.prop)) {
        await dbPlayers.updateOne({ _id: account._id }, {
          $set: {
            equippedLoadout: walletData.equippedLoadout,
            'loadout.primaryKnife': walletData.loadout.primaryKnife,
            'loadout.secondaryKnife': walletData.loadout.secondaryKnife
          }
        }).catch(() => {});
      }
      wallets[socket.id] = walletData;
      wallets[socket.id].playerId = account._id;
      wallets[socket.id].username = account.username;
      wallets[socket.id].isRegistered = true;
      wallets[socket.id].displayName = account.username;

      socket.authenticated = true;
      socket.authUsername = account.username;
      socket.authPlayerId = account._id;

      if (players[socket.id]) {
        players[socket.id].playerId = account._id;
        players[socket.id].username = account.username;
        players[socket.id].isRegistered = true;
        players[socket.id].displayName = account.username;
        applyWalletToPlayer(players[socket.id], socket.id);
        emitWallet(socket, players[socket.id]);
        if (players[socket.id].roomName) {
          io.to(players[socket.id].roomName).emit('stateUpdate', buildStateUpdatePayload(players[socket.id].roomName));
          broadcastLeaderboard(players[socket.id].roomName);
        }
      } else {
        emitWallet(socket, wallets[socket.id]);
      }

      socket.emit('loginResult', {
        ok: true,
        playerId: account._id,
        username: account.username,
        sessionToken,
        isRegistered: true,
        displayName: account.username,
        gender: account.gender || walletData.gender || null,
        genderLocked: typeof account.genderLocked === 'boolean' ? account.genderLocked : walletData.genderLocked,
        coins: walletData.coins,
        inventory: walletData.inventory,
        ownedSkins: walletData.ownedSkins,
        ownedWeapons: walletData.ownedWeapons,
        loadout: walletData.loadout,
        equippedLoadout: walletData.equippedLoadout,
        equippedSkin: walletData.equippedSkin
      });
    } catch (e) {
      socket.emit('loginResult', { ok: false, message: 'Login failed.' });
    }
  });

  socket.on('tokenLogin', async (payload) => {
    const username = payload && typeof payload.username === 'string' ? payload.username.trim() : '';
    const sessionToken = payload && typeof payload.sessionToken === 'string' ? payload.sessionToken.trim() : '';

    if (!dbPlayers) {
      socket.emit('tokenLoginResult', { ok: false, message: 'Database unavailable.' });
      return;
    }
    if (!username || !sessionToken || sessionToken.length < 16) {
      socket.emit('tokenLoginResult', { ok: false, valid: false, message: 'Invalid session token.' });
      return;
    }

    try {
      const account = await dbPlayers.findOne({
        username: { $regex: new RegExp('^' + username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') },
        sessionToken: sessionToken
      });
      if (!account) {
        socket.emit('tokenLoginResult', { ok: false, valid: false, message: 'Session expired or invalid.' });
        return;
      }

      authenticateSocketWithAccount(socket, account, sessionToken);
    } catch (e) {
      socket.emit('tokenLoginResult', { ok: false, message: 'Token authentication failed.' });
    }
  });

  socket.on('logoutAccount', async (payload) => {
    try {
      const username = (payload && typeof payload.username === 'string' && payload.username.trim()) || socket.authUsername;
      const sessionToken = (payload && typeof payload.sessionToken === 'string' && payload.sessionToken.trim());
      if (dbPlayers) {
        if (sessionToken) {
          await dbPlayers.updateOne({ sessionToken }, { $unset: { sessionToken: "" } }).catch(() => {});
        } else if (username) {
          await dbPlayers.updateOne(
            { username: { $regex: new RegExp('^' + username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') } },
            { $unset: { sessionToken: "" } }
          ).catch(() => {});
        } else if (socket.authPlayerId) {
          await dbPlayers.updateOne({ _id: socket.authPlayerId }, { $unset: { sessionToken: "" } }).catch(() => {});
        }
      }
    } catch (e) {}

    socket.authenticated = false;
    socket.authUsername = null;
    socket.authPlayerId = null;

    const guestId = 'player_' + Math.random().toString(36).substring(2, 11);
    const guestWallet = defaultWallet();
    guestWallet.playerId = guestId;
    wallets[socket.id] = guestWallet;

    if (players[socket.id]) {
      players[socket.id].playerId = guestId;
      players[socket.id].username = null;
      players[socket.id].isRegistered = false;
      players[socket.id].displayName = guestDisplayName(guestId);
      players[socket.id].equippedSkin = MALE_STARTER_ID;
      players[socket.id].equippedLoadout = cloneEquippedLoadout(DEFAULT_EQUIPPED_LOADOUT);
      players[socket.id].loadout = Object.assign({}, DEFAULT_LOADOUT);
      players[socket.id].inventory = DEFAULT_INVENTORY.slice();
      assignPlayerRoleWeapons(players[socket.id], 'primary');
      emitWallet(socket, players[socket.id]);
      if (players[socket.id].roomName) {
        io.to(players[socket.id].roomName).emit('stateUpdate', buildStateUpdatePayload(players[socket.id].roomName));
        broadcastLeaderboard(players[socket.id].roomName);
      }
    } else {
      emitWallet(socket, guestWallet);
    }

    socket.emit('logoutResult', { ok: true });
  });

  const handleJoinGame = async (data) => {
    if (players[socket.id]) return;
    data = data || {};

    const playerId = (socket.authenticated && socket.authPlayerId)
      ? socket.authPlayerId
      : ((typeof data.playerId === 'string' && data.playerId.trim())
          ? data.playerId.trim()
          : 'player_' + Math.random().toString(36).substring(2, 11));

    // --- Character Skin System: resolve chosen starter from client payload ---
    const chosenStarterId = getChosenStarterFromData(data);
    const isSocketAuth = !!(socket.authenticated && socket.authPlayerId === playerId);

    let walletData = null;
    if (dbPlayers) {
      try {
        const existing = await dbPlayers.findOne({ _id: playerId });
        if (existing && (isSocketAuth || !existing.isRegistered)) {
          const hadBadProp = sanitizePropEquippedLoadout(existing.equippedLoadout, existing.loadout);
          walletData = parseWalletDoc(existing);
          if (hadBadProp && dbPlayers) {
            await dbPlayers.updateOne({ _id: existing._id }, {
              $set: {
                equippedLoadout: walletData.equippedLoadout,
                'loadout.primaryKnife': walletData.loadout.primaryKnife,
                'loadout.secondaryKnife': walletData.loadout.secondaryKnife
              }
            }).catch(() => {});
          }
          const existingGender = existing.gender || walletData.gender || (existing.loadout && existing.loadout.equippedSkin === FEMALE_STARTER_ID ? 'female' : (existing.equippedSkin === FEMALE_STARTER_ID ? 'female' : null));
          const effectiveStarterId = existingGender === 'female' ? FEMALE_STARTER_ID : (existingGender === 'male' ? MALE_STARTER_ID : chosenStarterId);
          // Ensure the starter is in inventory
          if (!walletData.inventory.includes(effectiveStarterId)) {
            walletData.inventory = normalizeInventory(walletData.inventory, effectiveStarterId);
          }

          let activeSkin = (walletData.loadout && walletData.loadout.equippedSkin) || walletData.equippedSkin;

          // If client explicitly sent a valid skin, respect client's choice only if starter or owned by auth user
          const incomingSkin = (data && (data.equippedSkin || data.skinId));
          const cleanItem = incomingSkin ? itemForId(incomingSkin) : null;
          const cleanIncoming = cleanItem ? cleanItem.id : cleanItemId(incomingSkin);
          if (cleanIncoming && STORE_ITEMS[cleanIncoming] && STORE_ITEMS[cleanIncoming].type === 'skin') {
            if (isSocketAuth && walletData.inventory.includes(cleanIncoming)) {
              activeSkin = cleanIncoming;
            } else if (!isSocketAuth && STARTER_SKIN_IDS.includes(cleanIncoming)) {
              activeSkin = cleanIncoming;
            }
          }

          // Locked gender handling:
          const currentGender = existingGender || walletData.gender;
          if (currentGender) {
            const lockedStarter = currentGender === 'female' ? FEMALE_STARTER_ID : MALE_STARTER_ID;
            // If the active skin is a starter skin, it MUST be the locked starter skin
            if (STARTER_SKIN_IDS.includes(activeSkin)) {
              activeSkin = lockedStarter;
            }
            walletData.gender = currentGender;
            walletData.genderLocked = true;
          } else {
            // First time joining or not locked yet
            if (STARTER_SKIN_IDS.includes(activeSkin) && activeSkin !== chosenStarterId && !cleanIncoming) {
              activeSkin = chosenStarterId;
            }
            if (chosenStarterId && !walletData.genderLocked) {
              walletData.gender = chosenStarterId === FEMALE_STARTER_ID ? 'female' : 'male';
              walletData.genderLocked = true;
            }
          }

          // If activeSkin is invalid or empty, default to chosen starter
          if (!activeSkin || !STORE_ITEMS[activeSkin] || activeSkin === 'default') {
            activeSkin = effectiveStarterId;
          }

          if (!isSocketAuth) {
            // Strictly enforce starter skin and default loadout on guests
            activeSkin = chosenStarterId;
            walletData.equippedLoadout = cloneEquippedLoadout(DEFAULT_EQUIPPED_LOADOUT);
            walletData.loadout = {
              equippedSkin: activeSkin,
              primaryGun: DEFAULT_EQUIPPED_LOADOUT.hunter.primary,
              secondaryGun: DEFAULT_EQUIPPED_LOADOUT.hunter.secondary,
              primaryKnife: DEFAULT_EQUIPPED_LOADOUT.prop.primary,
              secondaryKnife: DEFAULT_EQUIPPED_LOADOUT.prop.secondary
            };
            walletData.inventory = Array.from(new Set([...DEFAULT_INVENTORY, activeSkin]));
            walletData.equippedSkin = activeSkin;
          } else {
            walletData.loadout.equippedSkin = activeSkin;
            walletData.equippedSkin = activeSkin;
            await persistNormalizedWallet(playerId, walletData);
          }
        } else {
          const hasGender = !!data.gender || !!data.starterSkin;
          const newDoc = buildDefaultPlayerDoc(playerId, chosenStarterId, hasGender);
          if (isSocketAuth) {
            await dbPlayers.insertOne(newDoc).catch(() => { });
          }
          walletData = parseWalletDoc(newDoc);
        }
      } catch (dbErr) {
        walletData = null;
      }
    }

    const matchType = data.matchType === 'private' ? 'private' : 'global';
    const fallbackZone = ZONE_DEFINITIONS[data.zone] || ZONE_DEFINITIONS.oldCityCenter;

    let roomName;
    let roomCode = null;
    let zone;

    if (matchType === 'private') {
      if (data.roomCode) {
        const code = String(data.roomCode).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, ROOM_CODE_LENGTH);
        const room = privateRooms.get(code);
        if (!room) {
          socket.emit('joinError', { message: `Room code "${code}" not found. Double-check the code with the host.` });
          return;
        }
        roomName = room.roomName;
        zone = ZONE_DEFINITIONS[room.zoneId] || fallbackZone;
        roomCode = code;
      } else {
        roomCode = generateRoomCode();
        zone = fallbackZone;
        roomName = `private_${roomCode}`;
        privateRooms.set(roomCode, {
          roomName,
          zoneId: zone.id,
          hunterFogDistance: DEFAULT_HUNTER_FOG_DISTANCE,
          propFogDistance: DEFAULT_PROP_FOG_DISTANCE
        });
      }
    } else {
      zone = fallbackZone;
      roomName = `global_${zone.id}`;
    }

    let requestedTimeLimit = null;
    if (data.timeLimit != null) {
      const parsedSeconds = Number.parseInt(data.timeLimit, 10);
      if (PRIVATE_TIME_LIMIT_OPTIONS.includes(parsedSeconds)) {
        requestedTimeLimit = parsedSeconds;
      }
    }

    if (requestedTimeLimit == null && data.matchLength != null) {
      const parsedMinutes = Number.parseInt(data.matchLength, 10);
      const seconds = parsedMinutes * 60;
      if (PRIVATE_TIME_LIMIT_OPTIONS.includes(seconds)) requestedTimeLimit = seconds;
    }
    if (requestedTimeLimit == null && data.matchDuration != null) {
      const parsedMinutes = Number.parseInt(data.matchDuration, 10);
      const seconds = parsedMinutes * 60;
      if (PRIVATE_TIME_LIMIT_OPTIONS.includes(seconds)) requestedTimeLimit = seconds;
    }

    const roomState = getOrCreateRoomState(roomName, zone, requestedTimeLimit, socket.id);
    const isLateJoiner = roomState.state === 'playing';
    const isHost = (matchType === 'private' && !data.roomCode);

    let spawnX, spawnZ, playerRole, playerHealth;
    if (isLateJoiner) {
      const spawn = randomSpawnPoint(zone);
      spawnX = spawn.x;
      spawnZ = spawn.z;
      playerRole = getLateJoinerRole(roomName);
      playerHealth = playerRole === 'hunter' ? HUNTER_MAX_HEALTH : PROP_MAX_HEALTH;
    } else {
      const spawn = lobbySpawn(roomPlayerCount(roomName));
      spawnX = spawn.x;
      spawnZ = spawn.z;
      playerRole = 'waiting';
      playerHealth = PROP_MAX_HEALTH;
    }

    players[socket.id] = {
      id: socket.id,
      x: spawnX,
      y: PLAYER_EYE_LEVEL,
      z: spawnZ,
      rotation: 0,
      yaw: 0,
      isMoving: false,
      zoneId: zone.id,
      zone,
      roomName,
      matchType,
      roomCode,
      role: playerRole,
      isProp: false,
      propId: null,
      disguise: null,
      currentDisguiseName: null,
      disguiseLoadToken: 0,
      alive: true,
      score: 0,
      health: playerHealth,
      hp: playerHealth,
      lastDamagedAt: 0,
      lastAttackedAt: 0,
      isPropHealing: false,
      isPassiveHealing: false,
      healCooldownUntil: 0,
      healEndTime: 0,
      npcStrikes: 0,
      disguiseBrokenAt: 0,
      isHost,
      playerId,
      coins: 0,
      inventory: DEFAULT_INVENTORY.slice(),
      loadout: Object.assign({}, DEFAULT_LOADOUT),
      equippedLoadout: cloneEquippedLoadout(DEFAULT_EQUIPPED_LOADOUT),
      equippedSkin: DEFAULT_LOADOUT.equippedSkin
    };

    if (walletData) wallets[socket.id] = walletData;
    applyWalletToPlayer(players[socket.id], socket.id);

    const incomingSkin = (data && (data.equippedSkin || data.skinId));
    if (incomingSkin) {
      const item = itemForId(incomingSkin);
      const cleanId = item ? item.id : cleanItemId(incomingSkin);
      if (cleanId && STORE_ITEMS[cleanId] && STORE_ITEMS[cleanId].type === 'skin' && cleanId !== 'default') {
        if (!isSocketAuth) {
          // Unauthenticated Guest: ignore any store skin ID!
        } else if (wallets[socket.id] && Array.isArray(wallets[socket.id].inventory) && wallets[socket.id].inventory.includes(cleanId)) {
          players[socket.id].equippedSkin = cleanId;
          players[socket.id].skinId = cleanId;
          players[socket.id].loadout.equippedSkin = cleanId;
          if (wallets[socket.id]) {
            wallets[socket.id].equippedSkin = cleanId;
            if (wallets[socket.id].loadout) wallets[socket.id].loadout.equippedSkin = cleanId;
          }
        }
      }
    }

    if (!isSocketAuth) {
      // Strictly enforce default player skin & starter weapon loadout for guests on the server side
      players[socket.id].equippedSkin = chosenStarterId;
      players[socket.id].skinId = chosenStarterId;
      players[socket.id].equippedLoadout = cloneEquippedLoadout(DEFAULT_EQUIPPED_LOADOUT);
      players[socket.id].loadout = {
        equippedSkin: chosenStarterId,
        primaryGun: DEFAULT_EQUIPPED_LOADOUT.hunter.primary,
        secondaryGun: DEFAULT_EQUIPPED_LOADOUT.hunter.secondary,
        primaryKnife: DEFAULT_EQUIPPED_LOADOUT.prop.primary,
        secondaryKnife: DEFAULT_EQUIPPED_LOADOUT.prop.secondary
      };
      players[socket.id].inventory = Array.from(new Set([...DEFAULT_INVENTORY, chosenStarterId]));
      players[socket.id].isRegistered = false;
      players[socket.id].username = null;
      players[socket.id].displayName = guestDisplayName(playerId);
      if (wallets[socket.id]) {
        wallets[socket.id].equippedSkin = chosenStarterId;
        wallets[socket.id].equippedLoadout = cloneEquippedLoadout(DEFAULT_EQUIPPED_LOADOUT);
        wallets[socket.id].loadout = Object.assign({}, players[socket.id].loadout);
        wallets[socket.id].inventory = players[socket.id].inventory.slice();
        wallets[socket.id].isRegistered = false;
        wallets[socket.id].username = null;
        wallets[socket.id].displayName = guestDisplayName(playerId);
      }
    }

    // Role-based active weapon assignment
    if (playerRole === 'hunter' || playerRole === 'prop') {
      assignPlayerRoleWeapons(players[socket.id], 'primary');
    } else {
      players[socket.id].activeWeaponSlot = 'primary';
      players[socket.id].activeWeaponId = players[socket.id].equippedLoadout.hunter.primary;
    }

    socket.join(roomName);

    const disguiseProps = getDisguisePropsForMap(zone.id);

    socket.emit('init', {
      id: socket.id,
      players: getRoomPlayers(roomName),
      npcs: serializeNPCs(),
      lootDrops,
      props: getPropsForZone(zone.id),
      disguiseProps,
      map,
      world: { width: WORLD_WIDTH, height: WORLD_HEIGHT, zones: ZONES },
      zone,
      roomName,
      roomCode,
      matchType,
      hostId: roomState.hostId,
      isHost,
      // Phase 3: the spawning player's persistent loadout (skin + weapon
      // models) loaded straight from the database.
      loadout: players[socket.id].loadout,
      equippedLoadout: players[socket.id].equippedLoadout,
      activeWeaponSlot: players[socket.id].activeWeaponSlot,
      activeWeaponId: players[socket.id].activeWeaponId,
      timeLeft: roomState.timeLeft,
      timeLimit: roomState.timeLimit,
      originalDuration: roomState.originalDuration,
      matchState: roomState.state,
      hunterFogDistance: roomState.hunterFogDistance || DEFAULT_HUNTER_FOG_DISTANCE,
      propFogDistance: roomState.propFogDistance || DEFAULT_PROP_FOG_DISTANCE,
      timeOfDay: getRoomTimeOfDay(roomState),
      cycleDurationMs: DAY_CYCLE_DURATION_MS,
      serverTime: Date.now()
    });
    socket.emit('disguiseProps', disguiseProps);

    socket.emit('timeUpdate', {
      timeLeft: roomState.timeLeft,
      timeLimit: roomState.timeLimit,
      originalDuration: roomState.originalDuration,
      state: roomState.state,
      intermissionSeconds: roomState.intermissionSeconds || INTERMISSION_SECONDS
    });
    socket.emit('timeSync', getTimeSyncPayload(roomState));

    emitRadarData(socket);
    emitWallet(socket, players[socket.id]);

    socket.broadcast.to(roomName).emit('playerJoined', {
      id: socket.id,
      // Serialized player: equippedSkin + loadout are ALWAYS present on the
      // packet, so existing clients can render the new player immediately.
      player: publicPlayerPayload(players[socket.id], socket.id)
    });
    socket.broadcast.to(roomName).emit('playerSkinUpdated', {
      id: socket.id,
      playerId: players[socket.id].playerId,
      equippedSkin: safeEquippedSkinId(players[socket.id]),
      skinId: safeEquippedSkinId(players[socket.id]),
      loadout: players[socket.id].loadout,
      player: publicPlayerPayload(players[socket.id], socket.id)
    });

    broadcastLeaderboard(roomName);
    sendRadarAfterStateChange();
  };

  socket.on('joinGame', handleJoinGame);
  socket.on('createRoom', (data) => handleJoinGame(Object.assign({ matchType: 'private', zone: 'oldCityCenter' }, (typeof data === 'object' && data) ? data : {})));
  socket.on('joinRoom', (data) => handleJoinGame(Object.assign({ matchType: 'private' }, (typeof data === 'string') ? { roomCode: data } : (data || {}))));

  socket.on('playerMove', (data) => {
    const player = players[socket.id];
    if (!player || !player.alive) return;
    if (!data || typeof data.x !== 'number' || typeof data.z !== 'number') {
      return;
    }

    const rs = getRoomState(player.roomName);
    const isLobbySpectator = player.role === 'waiting' || !rs || rs.state === 'waiting';
    const zone = isLobbySpectator ? LOBBY_AREA : (ZONE_DEFINITIONS[player.zoneId] || ZONE_DEFINITIONS.oldCityCenter);
    const constrained = constrainPosition(data.x, data.z, isLobbySpectator ? [] : map, zone);

    player.x = constrained.x;
    player.z = constrained.z;

    if (typeof data.y === 'number' && Number.isFinite(data.y)) {
      player.y = Math.max(0, Math.min(MAX_PLAYER_HEIGHT, data.y));
    }
    if (typeof data.groundY === 'number' && Number.isFinite(data.groundY)) {
      player.groundY = Math.max(0, Math.min(MAX_PLAYER_HEIGHT, data.groundY));
    }

    const rot = (typeof data.rotation === 'number') ? data.rotation : ((typeof data.yaw === 'number') ? data.yaw : (player.rotation || 0));
    player.rotation = rot;
    player.yaw = rot;
    player.isMoving = !!data.isMoving;

    // Fast direct broadcast to all other clients in room for smooth real-time interpolation
    const movePacket = {
      id: socket.id,
      x: player.x,
      y: player.y,
      z: player.z,
      position: { x: player.x, y: player.y, z: player.z },
      rotation: player.rotation,
      yaw: player.rotation,
      isMoving: player.isMoving,
      role: player.role,
      isProp: !!player.isProp,
      propType: player.propId || null,
      disguise: player.disguise || null,
      equippedSkin: safeEquippedSkinId(player),
      skinId: safeEquippedSkinId(player),
      equippedWeapon: (player.loadout && (player.loadout.primaryGun || player.loadout.equippedWeapon)) || 'standardGun',
      alive: player.alive !== false
    };
    socket.to(player.roomName).emit('playerMoved', movePacket);

    io.to(player.roomName).emit('stateUpdate', buildStateUpdatePayload(player.roomName));
    sendRadarAfterStateChange();
  });

  socket.on('disguise', (propId) => {
    const player = players[socket.id];
    if (!player || !player.alive || player.role !== 'prop' || getRoomState(player.roomName)?.state !== 'playing') return;

    if (player.isProp) {
      player.isProp = false;
      player.propId = null;
    } else {
      const prop = getPropsForZone(player.zoneId).find((item) => item.id === propId);
      if (!prop) return;
      const distance = Math.hypot(
        player.x - (prop.x + prop.width / 2),
        player.z - (prop.y + prop.height / 2)
      );
      if (distance <= DISGUISE_RADIUS) {
        player.isProp = true;
        player.propId = propId;
        player.disguiseBrokenAt = 0;
      }
    }
    io.to(player.roomName).emit('playerDisguised', {
      id: socket.id,
      isProp: !!player.isProp,
      propId: player.propId || null,
      propType: player.propId || null
    });
    io.to(player.roomName).emit('stateUpdate', buildStateUpdatePayload(player.roomName));
    sendRadarAfterStateChange();
  });

  socket.on('propDisguise', (data) => {
    const player = players[socket.id];
    if (!player || !player.alive || player.role !== 'prop') return;
    const rs = getRoomState(player.roomName);
    if (!rs || rs.state !== 'playing') return;

    if (!data || data === null || typeof data !== 'object' || data.propName === null || data.propName === undefined || !String(data.propName).trim()) {
      player.disguise = null;
      player.currentDisguiseName = null;
      player.disguiseLoadToken = (player.disguiseLoadToken || 0) + 1;
      player.isProp = false;
      player.propId = null;
      io.to(player.roomName).emit('playerDisguised', {
        id: socket.id,
        disguise: null,
        isProp: false,
        propId: null,
        propType: null
      });
      io.to(player.roomName).emit('stateUpdate', buildStateUpdatePayload(player.roomName));
      sendRadarAfterStateChange();
      return;
    }

    const propName = String(data.propName).trim();
    const zone = ZONE_DEFINITIONS[player.zoneId] || (rs && ZONE_DEFINITIONS[rs.zoneId]) || ZONE_DEFINITIONS.oldCityCenter;
    const allowedList = getDisguisePropsForMap(zone.id);
    const matched = allowedList.find((p) => p.name.toLowerCase() === propName.toLowerCase());
    if (!matched) {
      console.warn(`[PropDisguise] Rejected disguise request for "${propName}": not in map disguise list for zone "${zone.id}".`);
      return;
    }

    const MIN_HITBOX_DIM = 0.5;
    const MAX_HITBOX_DIM = 25.0;
    const rawHitbox = (data.hitbox && typeof data.hitbox === 'object') ? data.hitbox : {};
    function clampHitboxDim(val, fallback = 1.0) {
      const num = (typeof val === 'number' && Number.isFinite(val)) ? val : fallback;
      return Math.max(MIN_HITBOX_DIM, Math.min(MAX_HITBOX_DIM, Math.round(num * 100) / 100));
    }

    const hitbox = {
      width: clampHitboxDim(rawHitbox.width, 1.0),
      height: clampHitboxDim(rawHitbox.height, 1.0),
      depth: clampHitboxDim(rawHitbox.depth, 1.0)
    };

    player.disguise = {
      propName: matched.name,
      modelPath: matched.modelPath,
      hitbox
    };
    player.currentDisguiseName = matched.name;
    player.disguiseLoadToken = (player.disguiseLoadToken || 0) + 1;
    player.isProp = true;
    player.propId = matched.name;
    player.disguiseBrokenAt = 0;

    io.to(player.roomName).emit('playerDisguised', {
      id: socket.id,
      disguise: player.disguise,
      isProp: true,
      propId: matched.name,
      propType: matched.name
    });
    io.to(player.roomName).emit('stateUpdate', buildStateUpdatePayload(player.roomName));
    sendRadarAfterStateChange();
  });

  socket.on('shoot', (aim) => {
    const player = players[socket.id];
    const roomState = player ? getRoomState(player.roomName) : null;
    if (!player || !roomState || roomState.state !== 'playing' || !player.alive || player.role !== 'hunter') return;
    if (!aim || typeof aim.dx !== 'number' || typeof aim.dy !== 'number') {
      return;
    }
    player.lastAttackedAt = Date.now();
    player.isPassiveHealing = false;

    // Phase 1 — Hitscan "Teleport" Shooting.
    // No bullet entity is ever created. The server instantly marches an
    // invisible mathematical ray from the gun's barrel, finds the first thing
    // it touches (wall, prop, ghoul, enemy), applies the damage on this same
    // packet, and only then broadcasts what the shot looked like.
    const dir = normalizeAimVector(aim);
    const weaponType =
      aim.weaponType === 'primary' || aim.weaponType === 'secondary'
        ? aim.weaponType
        : (player.activeWeaponSlot || 'primary');

    // Keep active weapon state in sync with fired weapon type
    player.activeWeaponSlot = weaponType;
    const roleLoadout = (player.equippedLoadout && player.equippedLoadout.hunter) || DEFAULT_EQUIPPED_LOADOUT.hunter;
    player.activeWeaponId = roleLoadout[weaponType] || DEFAULT_EQUIPPED_LOADOUT.hunter[weaponType];

    // Phase 3: resolve the shooter's equipped weapon model for this slot so
    // every client renders the tracer with the correct skin/colour.
    const weaponSlot = weaponType === 'secondary' ? 'secondaryGun' : 'primaryGun';
    const equippedGunId = player.activeWeaponId
      || (player.loadout && player.loadout[weaponSlot])
      || DEFAULT_EQUIPPED_LOADOUT.hunter[weaponType];

    const eyeY = typeof player.y === 'number' ? player.y : PLAYER_EYE_LEVEL;
    const muzzle = {
      x: player.x + dir.x * MUZZLE_FORWARD_OFFSET,
      y: eyeY + dir.y * MUZZLE_FORWARD_OFFSET,
      z: player.z + dir.z * MUZZLE_FORWARD_OFFSET
    };

    const hit = castHitscanRay(socket.id, muzzle, dir, player.roomName, 'prop', false);

    io.to(player.roomName).emit('fireTracer', {
      ownerId: socket.id,
      kind: 'bullet',
      weaponType,
      weaponId: equippedGunId,
      hitType: hit.type,
      targetId: hit.victimId || hit.npcId || null,
      start: muzzle,
      end: hit.point
    });

    applyHitscanHit(hit, {
      ownerId: socket.id,
      roomName: player.roomName,
      damage: getBulletDamage(weaponType),
      isKnife: false
    });
  });

  socket.on('meleeAttack', () => {
    const attacker = players[socket.id];
    const roomState = attacker ? getRoomState(attacker.roomName) : null;
    if (!attacker || !roomState || roomState.state !== 'playing' || !attacker.alive) return;
    if (attacker.role !== 'prop' && attacker.role !== 'hunter') return;
    // Props can only swing close-range melee while undisguised (normal character form).
    if (attacker.role === 'prop' && (attacker.isProp || attacker.propId || attacker.isDisguised || attacker.disguise)) return;
    if (!Number.isFinite(attacker.x) || !Number.isFinite(attacker.z)) return;

    if (attacker.role === 'hunter') {
      attacker.lastAttackedAt = Date.now();
      attacker.isPassiveHealing = false;
    }

    // One swing, one pass: a hunter can only carve up props, a prop can only
    // carve up hunters (and, below, ghouls). The victim role is decided once
    // and the player table is walked once - no duplicated player loops.
    const victimRole = attacker.role === 'prop' ? 'hunter' : 'prop';
    const attackerY = typeof attacker.y === 'number' ? attacker.y : PLAYER_EYE_LEVEL;

    let hitAny = false;
    let killedSomething = false;

    // ---- Players: hunters melee props / props melee hunters ---------------
    for (const id in players) {
      if (id === socket.id) continue;
      const target = players[id];
      if (!target || !target.alive) continue;
      if (target.roomName !== attacker.roomName) continue;
      if (target.role !== victimRole) continue;
      if (!Number.isFinite(target.x) || !Number.isFinite(target.z)) continue;

      const targetY = typeof target.y === 'number' ? target.y : PLAYER_EYE_LEVEL;
      const dx = attacker.x - target.x;
      const dz = attacker.z - target.z;
      const dy = attackerY - targetY;
      const planarDistance = Math.hypot(dx, dz);
      const distance = Math.hypot(planarDistance, dy);

      const inRange = distance <= MELEE_RANGE || (planarDistance <= MELEE_RANGE && Math.abs(dy) <= 20);
      if (!inRange) continue;

      if (typeof target.health !== 'number') {
        target.health = target.role === 'hunter' ? HUNTER_MAX_HEALTH : PROP_MAX_HEALTH;
      }

      const wasDisguised = !!target.isProp || Boolean(target.disguise);
      target.health -= MELEE_DAMAGE;
      target.hp = target.health;
      target.lastDamagedAt = Date.now();
      if (target.role === 'hunter') {
        target.isPassiveHealing = false;
      } else if (target.role === 'prop' && target.isPropHealing) {
        target.isPropHealing = false;
        target.healCooldownUntil = Date.now() + PROP_ACTIVE_HEAL_COOLDOWN_MS;
        io.to(id).emit('healInterrupted');
      }
      hitAny = true;

      if (target.health <= 0) {
        target.health = 0;
        target.hp = 0;
        target.alive = false;
        target.isProp = false;
        target.propId = null;
        target.disguise = null;
        target.currentDisguiseName = null;
        resetPlayerHealState(target);
        killedSomething = true;

        if (wasDisguised && attacker.role === 'hunter') {
          io.to(attacker.roomName).emit('playerDisguised', {
            id: target.id || id,
            disguise: null,
            isProp: false,
            propId: null,
            propType: null
          });
        }

        attacker.score = (attacker.score || 0) + HUNTER_KILL_SCORE;
        attacker.coins = (attacker.coins || 0) + HUNTER_KILL_COINS;
        syncWalletFromPlayer(attacker, socket.id);
        if (dbPlayers && attacker.playerId) {
          dbPlayers.updateOne({ _id: attacker.playerId }, { $inc: { coins: HUNTER_KILL_COINS } }).catch(() => { });
        }
        emitWallet(socket, attacker);

        io.to(id).emit('died');
        io.to(id).emit('hit', { health: 0, wasMelee: true });
      } else {
        // A hunter's blade also rips a hiding prop out of its disguise.
        if (wasDisguised && attacker.role === 'hunter') {
          target.isProp = false;
          target.propId = null;
          target.disguise = null;
          target.currentDisguiseName = null;
          target.disguiseBrokenAt = Date.now();
          io.to(id).emit('disguiseBroken', { health: target.health });
          io.to(attacker.roomName).emit('playerDisguised', {
            id: target.id || id,
            disguise: null,
            isProp: false,
            propId: null,
            propType: null
          });
        }
        io.to(id).emit('hit', { health: target.health, wasMelee: true, disguiseBroken: wasDisguised && attacker.role === 'hunter' });
        io.to(id).emit('meleeDamaged');
      }
    }

    // ---- Ghouls (NPCs): props only ----------------------------------------
    // The skeleton ghoul is drawn at 12x on the client, so its melee volume is
    // a fat cylinder: 45 units of horizontal reach and 60 units of vertical
    // slack measured from its base.
    if (attacker.role === 'prop') {
      for (const npcId in npcs) {
        const npc = npcs[npcId];
        if (!npc) continue;

        const npcBaseY = typeof npc.y === 'number' ? npc.y : 0;
        const horizDist = Math.hypot(attacker.x - npc.x, attacker.z - npc.z);
        const vertDist = Math.abs(attackerY - npcBaseY);
        if (horizDist > GHOUL_MELEE_RADIUS || vertDist > GHOUL_MELEE_HEIGHT) continue;

        hitAny = true;
        const killed = registerNPCHit(npc);

        io.to(attacker.roomName).emit('npcHit', {
          npcId: npc.id,
          hitsTaken: npc.hitsTaken,
          maxHits: npc.maxHits,
          health: npc.health,
          isKnife: false,
          isMelee: true
        });

        if (killed) {
          killedSomething = true;
          // A melee ghoul kill pays coins only: 25 coins and 0 score, so the
          // default NPC_KILL_SCORE credit inside killNPC is overridden to 0.
          // killNPC still handles npcDied, the loot drop and the respawn timer.
          killNPC(npcId, npc, attacker.roomName, socket.id, { scoreAward: 0 });

          attacker.coins = (attacker.coins || 0) + GHOUL_MELEE_KILL_COINS;
          syncWalletFromPlayer(attacker, socket.id);
          if (dbPlayers && attacker.playerId) {
            dbPlayers.updateOne(
              { _id: attacker.playerId },
              { $inc: { coins: GHOUL_MELEE_KILL_COINS } }
            ).catch(() => { });
          }
          emitWallet(socket, attacker);
        }

        break; // one ghoul per swing
      }
    }

    if (hitAny) {
      io.to(socket.id).emit('meleeHit', { success: true });
      io.to(attacker.roomName).emit('stateUpdate', buildStateUpdatePayload(attacker.roomName));
      broadcastLeaderboard(attacker.roomName);
      sendRadarAfterStateChange();
      if (killedSomething) checkWinConditions(attacker.roomName);
    } else {
      io.to(socket.id).emit('meleeMiss');
    }
  });

  function handlePropHealRequest(socketId) {
    const player = players[socketId];
    const roomState = player ? getRoomState(player.roomName) : null;
    if (!player || !roomState || roomState.state !== 'playing' || !player.alive) return;
    if (player.role !== 'prop') return;
    if (player.health >= PROP_MAX_HEALTH) return;
    if (player.isPropHealing) return;
    const now = Date.now();
    if (player.healCooldownUntil && now < player.healCooldownUntil) return;

    player.isPropHealing = true;
    player.healStartedAt = now;
    player.healEndTime = now + PROP_ACTIVE_HEAL_DURATION_MS;
    io.to(player.roomName).emit('stateUpdate', buildStateUpdatePayload(player.roomName));
  }

  socket.on('requestHeal', () => {
    handlePropHealRequest(socket.id);
  });

  socket.on('requestPropHeal', () => {
    handlePropHealRequest(socket.id);
  });

  socket.on('respawn', () => {
    const player = players[socket.id];
    if (!player) return;

    const rs = getRoomState(player.roomName);
    const zone = ZONE_DEFINITIONS[player.zoneId] || ZONE_DEFINITIONS.oldCityCenter;
    const staysInLobby = player.role === 'waiting' || !rs || rs.state !== 'playing';
    const spawn = staysInLobby ? lobbySpawn(0) : randomSpawnPoint(zone);

    player.x = spawn.x;
    player.z = spawn.z;
    player.y = PLAYER_EYE_LEVEL;
    player.alive = true;
    player.isProp = false;
    player.propId = null;
    player.disguise = null;
    player.health = PROP_MAX_HEALTH;
    player.hp = PROP_MAX_HEALTH;
    player.npcStrikes = 0;
    player.disguiseBrokenAt = 0;
    resetPlayerHealState(player);
    if (player.role === 'hunter' || player.role === 'prop') {
      assignPlayerRoleWeapons(player, player.activeWeaponSlot || 'primary');
    }

    io.to(player.roomName).emit('stateUpdate', buildStateUpdatePayload(player.roomName));
    sendRadarAfterStateChange();
    broadcastLeaderboard(player.roomName);
  });

  socket.on('startMatch', () => {
    const player = players[socket.id]; const rs = player && getRoomState(player.roomName);
    if (!player || !rs || rs.state !== 'waiting' || !player.roomName.startsWith('private_') || rs.hostId !== socket.id) return;
    startRoom(player.roomName);
  });

  socket.on('updateRoomSettings', (data) => {
    const player = players[socket.id];
    if (!player) return;
    const roomName = player.roomName;
    const rs = getRoomState(roomName);
    if (!rs || !roomName.startsWith('private_') || rs.hostId !== socket.id) {
      return;
    }

    data = data || {};
    const zone = ZONE_DEFINITIONS[data.zoneId] || ZONE_DEFINITIONS[rs.zoneId];
    const parsedTime = Number.parseInt(data.timeLimit, 10);
    const timeLimit = PRIVATE_TIME_LIMIT_OPTIONS.includes(parsedTime) ? parsedTime : rs.timeLimit;

    rs.zoneId = zone.id;
    rs.timeLimit = timeLimit;
    rs.timeLeft = timeLimit;
    rs.originalDuration = timeLimit;

    if (data.hunterFogDistance != null) {
      const parsedHunter = Number.parseInt(data.hunterFogDistance, 10);
      if (!Number.isNaN(parsedHunter) && parsedHunter >= 150 && parsedHunter <= 3000) {
        rs.hunterFogDistance = parsedHunter;
      }
    }
    if (data.propFogDistance != null) {
      const parsedProp = Number.parseInt(data.propFogDistance, 10);
      if (!Number.isNaN(parsedProp) && parsedProp >= 50 && parsedProp <= 3000) {
        rs.propFogDistance = parsedProp;
      }
    }

    const code = roomName.slice('private_'.length);
    const privateRoom = privateRooms.get(code);
    if (privateRoom) {
      privateRoom.zoneId = zone.id;
      privateRoom.hunterFogDistance = rs.hunterFogDistance;
      privateRoom.propFogDistance = rs.propFogDistance;
    }

    for (const [id, pl] of Object.entries(players)) {
      if (pl.roomName === roomName) {
        pl.zoneId = zone.id;
        pl.zone = zone;
      }
    }

    const disguiseProps = getDisguisePropsForMap(zone.id);

    io.to(roomName).emit('roomSettingsChanged', {
      zoneId: zone.id,
      zone,
      disguiseProps,
      timeLimit,
      timeLeft: rs.timeLeft,
      hunterFogDistance: rs.hunterFogDistance,
      propFogDistance: rs.propFogDistance
    });
    io.to(roomName).emit('disguiseProps', disguiseProps);
    broadcastTimeUpdate(roomName);
  });

  async function handleStorePurchase(socket, payload, requiredType = null) {
    console.log('[buy-hit]', payload);
    const player = players[socket.id];
    const target = player || getWallet(socket.id);
    if (!target) return;

    let payloadPlayerId = null;
    const candidates = [];
    if (typeof payload === 'string') {
      candidates.push(payload);
    } else if (payload && typeof payload === 'object') {
      [payload.id, payload.itemId, payload.weaponId, payload.skinId, payload.item, payload.file, payload.name, payload.model].forEach(c => {
        if (c && typeof c === 'string') candidates.push(c);
      });
      payloadPlayerId = payload.playerId || null;
    }

    let item = null;
    for (const cand of candidates) {
      const trimmed = cand.trim();
      const clean = cleanItemId(trimmed) || trimmed;
      if (STORE_ITEMS[trimmed]) { item = STORE_ITEMS[trimmed]; break; }
      if (STORE_ITEMS[clean]) { item = STORE_ITEMS[clean]; break; }
      if (!clean.startsWith('l.') && STORE_ITEMS['l.' + clean]) { item = STORE_ITEMS['l.' + clean]; break; }
      if (clean.startsWith('l.') && STORE_ITEMS[clean.slice(2)]) { item = STORE_ITEMS[clean.slice(2)]; break; }

      // Check all 53 weapons and store items: exact match or case-insensitive ignoring .glb
      const candNorm = clean.replace(/\.glb$/i, '').toLowerCase();
      const candRawNorm = trimmed.replace(/\.glb$/i, '').toLowerCase();
      for (const [key, storeIt] of Object.entries(STORE_ITEMS)) {
        if (!storeIt) continue;
        const keyNorm = key.replace(/\.glb$/i, '').toLowerCase();
        const idNorm = (storeIt.id || '').replace(/\.glb$/i, '').toLowerCase();
        const fileNorm = (storeIt.file || '').replace(/\.glb$/i, '').toLowerCase();
        if (keyNorm === candNorm || keyNorm === candRawNorm ||
            idNorm === candNorm || idNorm === candRawNorm ||
            fileNorm === candNorm || fileNorm === candRawNorm) {
          item = storeIt;
          break;
        }
        const keyNoL = keyNorm.replace(/^l\./, '');
        const candNoL = candNorm.replace(/^l\./, '');
        if (keyNoL === candNoL) {
          item = storeIt;
          break;
        }
      }
      if (item) break;

      const found = findStoreItem(trimmed) || findStoreItem(clean);
      if (found) { item = found; break; }
    }

    const currentTargetCoins = (target && typeof target.coins === 'number') ? target.coins : 0;

    if (!item) {
      console.log('[buy-server]', payload, 'found: false', 'coinsBefore:', currentTargetCoins, 'coinsAfter:', currentTargetCoins);
      socket.emit('buyResult', Object.assign({
        ok: false,
        message: 'Unknown item.'
      }, walletPayloadFields(target)));
      return;
    }

    const itemPrice = (typeof item.price === 'number') ? item.price : ((typeof item.cost === 'number') ? item.cost : 0);

    if (itemPrice <= 0) {
      console.log('[buy-server]', payload, 'found:', !!item, 'coinsBefore:', currentTargetCoins, 'coinsAfter:', currentTargetCoins);
      socket.emit('buyResult', Object.assign({
        ok: false,
        message: item.type === 'skin' ? 'Starter skins are free — equip them instead.' : 'Default items are permanently owned — equip them instead.'
      }, walletPayloadFields(target)));
      return;
    }

    if (!Array.isArray(target.inventory)) target.inventory = DEFAULT_INVENTORY.slice();

    const playerId = payloadPlayerId ||
      target.playerId ||
      (player && player.playerId) ||
      (wallets[socket.id] && wallets[socket.id].playerId) ||
      null;

    if (playerId) {
      target.playerId = playerId;
      if (wallets[socket.id]) wallets[socket.id].playerId = playerId;
      if (player) player.playerId = playerId;
    }

    let currentCoins = (target && typeof target.coins === 'number') ? target.coins : 0;

    if (dbPlayers && playerId) {
      try {
        await ensurePlayerDoc(playerId);
        const existingDoc = await dbPlayers.findOne({ _id: playerId });
        if (existingDoc) {
          if (typeof existingDoc.coins === 'number') {
            currentCoins = Math.max(currentCoins, existingDoc.coins);
            target.coins = currentCoins;
          }
          if (Array.isArray(existingDoc.inventory) && (existingDoc.inventory.includes(item.id) || normalizeInventory(existingDoc.inventory).includes(item.id))) {
            target.inventory = normalizeInventory(existingDoc.inventory);
            console.log('[buy-server]', payload, 'found:', !!item, 'coinsBefore:', currentCoins, 'coinsAfter:', currentCoins);
            socket.emit('buyResult', Object.assign({ ok: false, message: 'Already owned.' }, walletPayloadFields(target)));
            emitWallet(socket, target);
            return;
          }
        }
      } catch (err) {
        console.error('[server] Error reading player doc for purchase:', err);
      }
    }

    const ownedAlready = normalizeInventory(target).includes(item.id) ||
      (Array.isArray(target.inventory) && target.inventory.includes(item.id));
    if (ownedAlready) {
      console.log('[buy-server]', payload, 'found:', !!item, 'coinsBefore:', currentCoins, 'coinsAfter:', currentCoins);
      socket.emit('buyResult', Object.assign({ ok: false, message: 'Already owned.' }, walletPayloadFields(target)));
      return;
    }

    if (currentCoins < itemPrice) {
      console.log('[buy-server]', payload, 'found:', !!item, 'coinsBefore:', currentCoins, 'coinsAfter:', currentCoins);
      socket.emit('buyResult', Object.assign({ ok: false, message: 'Not enough coins.' }, walletPayloadFields(target)));
      return;
    }

    const before = currentCoins;
    const newCoins = currentCoins - itemPrice;
    const after = newCoins;

    target.coins = newCoins;
    if (!target.inventory.includes(item.id)) {
      target.inventory.push(item.id);
    }
    target.inventory = normalizeInventory(target);
    target.loadout = normalizeLoadout(target.loadout, target.inventory);
    target.equippedSkin = target.loadout.equippedSkin;

    const ownedWeapons = target.inventory.filter(id => STORE_ITEMS[id] && STORE_ITEMS[id].type !== 'skin');
    target.ownedWeapons = ownedWeapons;

    if (player) {
      player.coins = newCoins;
      player.inventory = target.inventory.slice();
      player.ownedWeapons = ownedWeapons.slice();
      player.loadout = Object.assign({}, target.loadout);
      player.equippedSkin = target.equippedSkin;
      syncWalletFromPlayer(player, socket.id);
    }
    if (wallets[socket.id]) {
      wallets[socket.id].coins = newCoins;
      wallets[socket.id].inventory = target.inventory.slice();
      wallets[socket.id].ownedWeapons = ownedWeapons.slice();
      wallets[socket.id].loadout = Object.assign({}, target.loadout);
      wallets[socket.id].equippedSkin = target.equippedSkin;
      if (playerId) wallets[socket.id].playerId = playerId;
    }

    if (dbPlayers && playerId) {
      try {
        await dbPlayers.updateOne(
          { _id: playerId },
          {
            $set: {
              coins: newCoins,
              inventory: target.inventory,
              ownedWeapons: ownedWeapons,
              loadout: target.loadout,
              equippedSkin: target.equippedSkin
            }
          },
          { upsert: true }
        );
      } catch (dbErr) {
        console.error('[server] MongoDB error during purchase save:', dbErr);
      }
    }

    console.log('[buy-server]', payload, 'found:', !!item, 'coinsBefore:', before, 'coinsAfter:', after);

    const payloadResult = Object.assign({
      ok: true,
      itemId: item.id
    }, walletPayloadFields(target));

    socket.emit('buyResult', payloadResult);
    emitWallet(socket, target);
  }

  socket.on('buyItem', async (payload) => {
    console.log('[buy-hit]', payload);
    await handleStorePurchase(socket, payload);
  });

  socket.on('storeBuy', async (payload) => {
    console.log('[buy-hit]', payload);
    await handleStorePurchase(socket, payload);
  });

  socket.on('equipItem', async (payload) => {
    const player = players[socket.id];
    const target = player || getWallet(socket.id);
    if (!target) return;

    let rawId = null;
    let payloadPlayerId = null;
    if (typeof payload === 'string') {
      rawId = payload;
    } else if (payload && typeof payload === 'object') {
      rawId = payload.itemId || payload.id || payload.weaponId || payload.skinId || payload.item || payload.file || payload.name || payload.model || null;
      payloadPlayerId = payload.playerId || null;
    }

    const clean = cleanItemId(rawId) || rawId;
    const item = findStoreItem(rawId) || findStoreItem(clean) || itemForId(clean) || itemForId(rawId);
    if (!item) {
      socket.emit('equipResult', Object.assign({ ok: false, message: 'Unknown item.' }, walletPayloadFields(target)));
      return;
    }
    const slot = item.slot;
    if (!LOADOUT_SLOTS.includes(slot)) {
      socket.emit('equipResult', Object.assign({ ok: false, message: 'Item cannot be equipped.' }, walletPayloadFields(target)));
      return;
    }
    if (!Array.isArray(target.inventory)) target.inventory = DEFAULT_INVENTORY.slice();

    const playerId = payloadPlayerId ||
      target.playerId ||
      (player && player.playerId) ||
      (wallets[socket.id] && wallets[socket.id].playerId) ||
      socket.authPlayerId ||
      null;

    if (playerId) {
      target.playerId = playerId;
      if (wallets[socket.id]) wallets[socket.id].playerId = playerId;
      if (player) player.playerId = playerId;
    }

    let dbDoc = null;
    if (dbPlayers && playerId) {
      try {
        dbDoc = await dbPlayers.findOne({ _id: playerId });
      } catch (e) {}
    }

    // Ownership gate: item must be owned across any MongoDB/target array, or be a free default item.
    const isFree = item.type === 'skin'
      ? (STARTER_SKIN_IDS.includes(item.id) || (typeof item.cost === 'number' && item.cost <= 0) || (typeof item.price === 'number' && item.price <= 0))
      : isStarterOrFreeWeapon(item);
    const isOwned = isFree ||
      checkWeaponOwnership(target, item, dbDoc) ||
      normalizeInventory(target).includes(item.id) ||
      (Array.isArray(target.inventory) && target.inventory.includes(item.id));
    if (!isOwned) {
      socket.emit('equipResult', Object.assign({ ok: false, message: 'Item not owned.' }, walletPayloadFields(target)));
      return;
    }

    if (Array.isArray(target.inventory) && !target.inventory.includes(item.id)) {
      target.inventory.push(item.id);
    }
    if (item.type !== 'skin' && Array.isArray(target.ownedWeapons) && !target.ownedWeapons.includes(item.id)) {
      target.ownedWeapons.push(item.id);
    }

    let updateRole = null;
    let updateSlot = null;
    if (slot === 'primaryGun') { updateRole = 'hunter'; updateSlot = 'primary'; }
    else if (slot === 'secondaryGun') { updateRole = 'hunter'; updateSlot = 'secondary'; }
    else if (slot === 'primaryKnife') { updateRole = 'prop'; updateSlot = 'primary'; }
    else if (slot === 'secondaryKnife') { updateRole = 'prop'; updateSlot = 'secondary'; }

    const isLegendary = isLegendaryWeapon(item) || isLegendaryWeapon(clean) || isLegendaryWeapon(rawId);
    if (isLegendary && (updateRole === 'prop' || slot === 'primaryKnife' || slot === 'secondaryKnife')) {
      socket.emit('equipResult', Object.assign({
        ok: false,
        message: 'Legendary weapons can only be equipped as Hunter weapons.'
      }, walletPayloadFields(target)));
      return;
    }

    if (dbPlayers && playerId) {
      try {
        await ensurePlayerDoc(playerId);
        const update = { [`loadout.${slot}`]: item.id };
        if (updateRole && updateSlot) {
          update[`equippedLoadout.${updateRole}.${updateSlot}`] = item.id;
        }
        if (slot === 'equippedSkin') update.equippedSkin = item.id; // legacy mirror
        await dbPlayers.updateOne(
          { _id: playerId },
          { $set: update },
          { upsert: true }
        );
        const fresh = parseWalletDoc(await dbPlayers.findOne({ _id: playerId }));
        applyParsedWallet(target, fresh);
      } catch (dbErr) {
        socket.emit('equipResult', Object.assign({ ok: false, message: 'Store unavailable, try again.' }, walletPayloadFields(target)));
        return;
      }
    } else {
      // In-memory fallback (database offline).
      target.loadout = normalizeLoadout(target.loadout, target.inventory);
      target.loadout[slot] = item.id;
      if (updateRole && updateSlot) {
        if (!target.equippedLoadout) target.equippedLoadout = cloneEquippedLoadout(DEFAULT_EQUIPPED_LOADOUT);
        target.equippedLoadout[updateRole][updateSlot] = item.id;
      }
      target.equippedSkin = target.loadout.equippedSkin;
    }

    if (player) {
      if (updateRole && updateSlot) {
        if (!player.equippedLoadout) player.equippedLoadout = cloneEquippedLoadout(DEFAULT_EQUIPPED_LOADOUT);
        player.equippedLoadout[updateRole][updateSlot] = item.id;
        if (player.role === updateRole) {
          player.roleWeapons = {
            primary: player.equippedLoadout[updateRole].primary,
            secondary: player.equippedLoadout[updateRole].secondary
          };
          if (player.activeWeaponSlot === updateSlot) {
            player.activeWeaponId = item.id;
          }
        }
      }
      syncWalletFromPlayer(player, socket.id);
    }

    socket.emit('equipResult', Object.assign({
      ok: true,
      itemId: item.id,
      slot
    }, walletPayloadFields(target)));
    emitWallet(socket, target);
    if (player && player.roomName) {
      if (item.type === 'skin' || slot === 'equippedSkin') {
        player.equippedSkin = item.id;
        if (player.loadout) player.loadout.equippedSkin = item.id;
        io.to(player.roomName).emit('playerSkinUpdated', {
          id: socket.id,
          playerId: player.playerId,
          equippedSkin: item.id,
          skinId: item.id,
          loadout: player.loadout,
          player: publicPlayerPayload(player, socket.id)
        });
      }
      io.to(player.roomName).emit('stateUpdate', buildStateUpdatePayload(player.roomName));
    }
  });

  socket.on('equipLoadoutWeapon', async (payload) => {
    const player = players[socket.id];
    const target = player || getWallet(socket.id);
    if (!target) return;

    if (!socket.authenticated || !socket.authPlayerId) {
      socket.emit('equipLoadoutWeaponResult', Object.assign({
        ok: false,
        message: 'Authentication required to equip loadout weapons.'
      }, walletPayloadFields(target)));
      return;
    }

    payload = payload || {};
    const role = typeof payload.role === 'string' ? payload.role.toLowerCase().trim() : '';
    const slot = typeof payload.slot === 'string' ? payload.slot.toLowerCase().trim() : '';
    const rawWeaponId = payload.weaponId || payload.itemId || payload.id || null;

    if (role !== 'hunter' && role !== 'prop') {
      socket.emit('equipLoadoutWeaponResult', Object.assign({
        ok: false,
        message: 'Invalid role. Must be hunter or prop.'
      }, walletPayloadFields(target)));
      return;
    }

    if (slot !== 'primary' && slot !== 'secondary') {
      socket.emit('equipLoadoutWeaponResult', Object.assign({
        ok: false,
        message: 'Invalid slot. Must be primary or secondary.'
      }, walletPayloadFields(target)));
      return;
    }

    const clean = cleanItemId(rawWeaponId) || rawWeaponId;
    const item = findStoreItem(rawWeaponId) || findStoreItem(clean) || itemForId(clean) || itemForId(rawWeaponId);
    if (!item || item.type === 'skin') {
      socket.emit('equipLoadoutWeaponResult', Object.assign({
        ok: false,
        message: 'Invalid weapon.'
      }, walletPayloadFields(target)));
      return;
    }

    // Role compatibility check
    const isLegendary = isLegendaryWeapon(item) || isLegendaryWeapon(clean) || isLegendaryWeapon(rawWeaponId);
    if (isLegendary) {
      if (role === 'prop') {
        socket.emit('equipLoadoutWeaponResult', Object.assign({
          ok: false,
          message: 'Legendary weapons can only be equipped as Hunter weapons.'
        }, walletPayloadFields(target)));
        return;
      }
      // Allowed normally when role === 'hunter' (primary or secondary)
    } else {
      if (role === 'hunter' && (item.type === 'propWeapon' || item.slot === 'primaryKnife' || item.slot === 'secondaryKnife')) {
        socket.emit('equipLoadoutWeaponResult', Object.assign({
          ok: false,
          message: 'Weapon is not suitable for Hunter role.'
        }, walletPayloadFields(target)));
        return;
      }
      if (role === 'prop' && (item.type === 'hunterWeapon' || item.slot === 'primaryGun' || item.slot === 'secondaryGun')) {
        socket.emit('equipLoadoutWeaponResult', Object.assign({
          ok: false,
          message: 'Weapon is not suitable for Prop role.'
        }, walletPayloadFields(target)));
        return;
      }
    }

    const playerId = socket.authPlayerId;
    let dbDoc = null;
    if (dbPlayers && playerId) {
      try {
        dbDoc = await dbPlayers.findOne({ _id: playerId });
      } catch (e) {}
    }

    const isOwned = checkWeaponOwnership(target, item, dbDoc) ||
      (Array.isArray(target.inventory) && target.inventory.some(c => matchesWeapon(c, item))) ||
      normalizeInventory(target).some(c => matchesWeapon(c, item));
    if (!isOwned) {
      socket.emit('equipLoadoutWeaponResult', Object.assign({
        ok: false,
        message: 'Weapon not owned.'
      }, walletPayloadFields(target)));
      return;
    }

    if (Array.isArray(target.inventory) && !target.inventory.includes(item.id)) {
      target.inventory.push(item.id);
    }
    if (Array.isArray(target.ownedWeapons) && !target.ownedWeapons.includes(item.id)) {
      target.ownedWeapons.push(item.id);
    }

    const legacySlot = role === 'hunter'
      ? (slot === 'secondary' ? 'secondaryGun' : 'primaryGun')
      : (slot === 'secondary' ? 'secondaryKnife' : 'primaryKnife');

    if (dbPlayers && playerId) {
      try {
        await ensurePlayerDoc(playerId);
        const update = {
          [`equippedLoadout.${role}.${slot}`]: item.id,
          [`loadout.${legacySlot}`]: item.id
        };
        await dbPlayers.updateOne({ _id: playerId }, {
          $set: update,
          $addToSet: { inventory: item.id, ownedWeapons: item.id }
        }, { upsert: true });
        const fresh = parseWalletDoc(await dbPlayers.findOne({ _id: playerId }));
        applyParsedWallet(target, fresh);
      } catch (err) {
        socket.emit('equipLoadoutWeaponResult', Object.assign({
          ok: false,
          message: 'Database error saving loadout.'
        }, walletPayloadFields(target)));
        return;
      }
    } else {
      if (!target.equippedLoadout) target.equippedLoadout = cloneEquippedLoadout(DEFAULT_EQUIPPED_LOADOUT);
      target.equippedLoadout[role][slot] = item.id;
      if (!target.loadout) target.loadout = Object.assign({}, DEFAULT_LOADOUT);
      target.loadout[legacySlot] = item.id;
    }

    if (player) {
      if (!player.equippedLoadout) player.equippedLoadout = cloneEquippedLoadout(DEFAULT_EQUIPPED_LOADOUT);
      player.equippedLoadout[role][slot] = item.id;
      player.loadout[legacySlot] = item.id;
      if (player.role === role) {
        player.roleWeapons = {
          primary: player.equippedLoadout[role].primary,
          secondary: player.equippedLoadout[role].secondary
        };
        if (player.activeWeaponSlot === slot) {
          player.activeWeaponId = item.id;
        }
      }
      syncWalletFromPlayer(player, socket.id);
    }

    socket.emit('equipLoadoutWeaponResult', Object.assign({
      ok: true,
      role,
      slot,
      weaponId: item.id,
      equippedLoadout: target.equippedLoadout,
      loadout: target.loadout
    }, walletPayloadFields(target)));

    emitWallet(socket, target);

    if (player && player.roomName) {
      if (player.role === role && player.activeWeaponSlot === slot) {
        io.to(player.roomName).emit('weaponSwitched', {
          id: socket.id,
          activeWeaponSlot: player.activeWeaponSlot,
          activeWeaponId: player.activeWeaponId
        });
        io.to(player.roomName).emit('playerWeaponSwitched', {
          id: socket.id,
          activeWeaponSlot: player.activeWeaponSlot,
          activeWeaponId: player.activeWeaponId
        });
      }
      io.to(player.roomName).emit('stateUpdate', buildStateUpdatePayload(player.roomName));
    }
  });

  function handleWeaponSwitch(socket, payload) {
    const player = players[socket.id];
    if (!player || !player.alive) return;

    let targetSlot = null;
    if (typeof payload === 'string') {
      const s = payload.toLowerCase().trim();
      if (s === 'primary' || s === '1') targetSlot = 'primary';
      else if (s === 'secondary' || s === '2') targetSlot = 'secondary';
    } else if (payload && typeof payload === 'object') {
      const raw = payload.slot || payload.weaponSlot || payload.weaponType || payload.activeWeaponSlot;
      if (typeof raw === 'string') {
        const s = raw.toLowerCase().trim();
        if (s === 'primary' || s === '1') targetSlot = 'primary';
        else if (s === 'secondary' || s === '2') targetSlot = 'secondary';
      } else if (payload.weaponId) {
        const role = player.role === 'prop' ? 'prop' : 'hunter';
        const roleLoadout = (player.equippedLoadout && player.equippedLoadout[role]) || DEFAULT_EQUIPPED_LOADOUT[role];
        if (payload.weaponId === roleLoadout.primary) targetSlot = 'primary';
        else if (payload.weaponId === roleLoadout.secondary) targetSlot = 'secondary';
      }
    }

    if (targetSlot !== 'primary' && targetSlot !== 'secondary') {
      return;
    }

    const role = player.role === 'prop' ? 'prop' : 'hunter';
    const loadout = player.equippedLoadout || DEFAULT_EQUIPPED_LOADOUT;
    const roleLoadout = (loadout && loadout[role]) || DEFAULT_EQUIPPED_LOADOUT[role];
    const weaponId = roleLoadout[targetSlot] || DEFAULT_EQUIPPED_LOADOUT[role][targetSlot];

    player.activeWeaponSlot = targetSlot;
    player.activeWeaponId = weaponId;
    if (!player.roleWeapons) {
      player.roleWeapons = {
        primary: roleLoadout.primary || DEFAULT_EQUIPPED_LOADOUT[role].primary,
        secondary: roleLoadout.secondary || DEFAULT_EQUIPPED_LOADOUT[role].secondary
      };
    }

    const broadcastPayload = {
      id: socket.id,
      activeWeaponSlot: player.activeWeaponSlot,
      activeWeaponId: player.activeWeaponId
    };

    if (player.roomName) {
      io.to(player.roomName).emit('weaponSwitched', broadcastPayload);
      io.to(player.roomName).emit('playerWeaponSwitched', broadcastPayload);
      io.to(player.roomName).emit('playerWeaponUpdated', {
        id: socket.id,
        playerId: player.playerId,
        activeWeaponSlot: player.activeWeaponSlot,
        activeWeaponId: player.activeWeaponId,
        weaponId: player.activeWeaponId,
        weaponSlot: player.activeWeaponSlot
      });
      io.to(player.roomName).emit('stateUpdate', buildStateUpdatePayload(player.roomName));
    }
  }

  socket.on('switchWeapon', (payload) => handleWeaponSwitch(socket, payload));
  socket.on('weaponSwitch', (payload) => handleWeaponSwitch(socket, payload));


  socket.on('setGender', async (payload) => {
    const rawGender = payload && typeof payload === 'object' ? (payload.gender || payload.starterGender) : payload;
    const requestedGender = typeof rawGender === 'string' ? rawGender.trim().toLowerCase() : null;
    if (requestedGender !== 'male' && requestedGender !== 'female') {
      socket.emit('genderResult', { ok: false, message: 'Invalid character gender.' });
      return;
    }
    const playerId = (payload && typeof payload === 'object' && payload.playerId) ||
      (players[socket.id] && players[socket.id].playerId) ||
      (wallets[socket.id] && wallets[socket.id].playerId);

    const target = players[socket.id] || wallets[socket.id] || getWallet(socket.id);
    const starterId = requestedGender === 'female' ? FEMALE_STARTER_ID : MALE_STARTER_ID;

    if (dbPlayers && playerId) {
      try {
        const doc = await dbPlayers.findOne({ _id: playerId });
        if (doc && doc.genderLocked) {
          if (doc.gender && doc.gender !== requestedGender) {
            socket.emit('genderResult', { ok: false, message: 'Character choice is permanently locked.', gender: doc.gender, genderLocked: true });
            return;
          }
          // Already locked to requestedGender
          socket.emit('genderResult', { ok: true, gender: doc.gender, genderLocked: true });
          return;
        }

        await ensurePlayerDoc(playerId, starterId);
        const updateRes = await dbPlayers.updateOne(
          { _id: playerId, $or: [{ genderLocked: { $ne: true } }, { gender: requestedGender }] },
          {
            $set: { gender: requestedGender, genderLocked: true },
            $addToSet: { inventory: starterId }
          }
        );
        if (updateRes.matchedCount === 0) {
          socket.emit('genderResult', { ok: false, message: 'Character choice is permanently locked.' });
          return;
        }
        const fresh = parseWalletDoc(await dbPlayers.findOne({ _id: playerId }));
        applyParsedWallet(target, fresh);
        target.gender = requestedGender;
        target.genderLocked = true;
        if (players[socket.id]) {
          players[socket.id].gender = requestedGender;
          players[socket.id].genderLocked = true;
        }
        emitWallet(socket, target);
        socket.emit('genderResult', { ok: true, gender: requestedGender, genderLocked: true });
      } catch (err) {
        socket.emit('genderResult', { ok: false, message: 'Database error locking character choice.' });
      }
    } else {
      if (target.genderLocked && target.gender && target.gender !== requestedGender) {
        socket.emit('genderResult', { ok: false, message: 'Character choice is permanently locked.', gender: target.gender, genderLocked: true });
        return;
      }
      target.gender = requestedGender;
      target.genderLocked = true;
      if (!target.inventory.includes(starterId)) target.inventory.push(starterId);
      if (players[socket.id]) {
        players[socket.id].gender = requestedGender;
        players[socket.id].genderLocked = true;
      }
      emitWallet(socket, target);
      socket.emit('genderResult', { ok: true, gender: requestedGender, genderLocked: true });
    }
  });

  socket.on('equipSkin', async (skinId) => {
    // Dedicated skin equip path required by the character skin system.
    // Validates ownership before updating loadout.equippedSkin.
    const player = players[socket.id];
    const target = player || wallets[socket.id];
    if (!target) return;

    // Accept either raw string id or object { skinId, id, equippedSkin, gender }
    let rawId = null;
    let requestedGender = null;
    if (typeof skinId === 'string') rawId = skinId;
    else if (skinId && typeof skinId === 'object') {
      rawId = skinId.skinId || skinId.id || skinId.equippedSkin || skinId.skin || null;
      if (typeof skinId.gender === 'string') {
        const g = skinId.gender.trim().toLowerCase();
        if (g === 'male' || g === 'female') requestedGender = g;
      }
    }

    const item = itemForId(rawId);
    if (!item || item.type !== 'skin') {
      socket.emit('equipResult', Object.assign({ ok: false, message: 'Unknown skin.' }, walletPayloadFields(target)));
      return;
    }

    if (!Array.isArray(target.inventory)) target.inventory = DEFAULT_INVENTORY.slice();

    // Starter skin identification
    const isStarter = STARTER_SKIN_IDS.includes(item.id) || (typeof item.cost === 'number' && item.cost <= 0) || (typeof item.price === 'number' && item.price <= 0);

    const playerId = (typeof skinId === 'object' && skinId && skinId.playerId) ||
      target.playerId ||
      (player && player.playerId) ||
      (wallets[socket.id] && wallets[socket.id].playerId) ||
      null;

    // Gender Lock enforcement: reject any attempt to switch gender once locked
    if (dbPlayers && playerId) {
      const existingDoc = await dbPlayers.findOne({ _id: playerId });
      if (existingDoc && existingDoc.genderLocked && existingDoc.gender) {
        const currentLockedGender = existingDoc.gender;
        if (requestedGender && requestedGender !== currentLockedGender) {
          socket.emit('equipResult', Object.assign({ ok: false, message: 'Character choice is permanently locked.' }, walletPayloadFields(target)));
          return;
        }
        if (isStarter) {
          const expectedStarter = currentLockedGender === 'female' ? FEMALE_STARTER_ID : MALE_STARTER_ID;
          if (item.id !== expectedStarter) {
            socket.emit('equipResult', Object.assign({ ok: false, message: 'Character choice is permanently locked.' }, walletPayloadFields(target)));
            return;
          }
        }
      }
    } else if (target && target.genderLocked && target.gender) {
      const currentLockedGender = target.gender;
      if (requestedGender && requestedGender !== currentLockedGender) {
        socket.emit('equipResult', Object.assign({ ok: false, message: 'Character choice is permanently locked.' }, walletPayloadFields(target)));
        return;
      }
      if (isStarter) {
        const expectedStarter = currentLockedGender === 'female' ? FEMALE_STARTER_ID : MALE_STARTER_ID;
        if (item.id !== expectedStarter) {
          socket.emit('equipResult', Object.assign({ ok: false, message: 'Character choice is permanently locked.' }, walletPayloadFields(target)));
          return;
        }
      }
    }

    // Ownership gate: must be a starter skin, free skin, or already owned in inventory
    const isOwned = isStarter || normalizeInventory(target).includes(item.id) || (Array.isArray(target.inventory) && target.inventory.includes(item.id));
    if (!isOwned) {
      socket.emit('equipResult', Object.assign({ ok: false, message: 'Skin not owned.' }, walletPayloadFields(target)));
      return;
    }

    if (dbPlayers && playerId) {
      try {
        await ensurePlayerDoc(playerId, item.id);
        const updateFields = { 'loadout.equippedSkin': item.id, equippedSkin: item.id };
        const chosenGender = requestedGender || (item.id === FEMALE_STARTER_ID ? 'female' : (item.id === MALE_STARTER_ID ? 'male' : null));
        if (chosenGender) {
          const doc = await dbPlayers.findOne({ _id: playerId });
          if (!doc || !doc.genderLocked) {
            updateFields.gender = chosenGender;
            updateFields.genderLocked = true;
          }
        }
        const updateOp = { $set: updateFields };
        if (isStarter) {
          updateOp.$addToSet = { inventory: item.id };
        }
        await dbPlayers.updateOne(
          { _id: playerId },
          updateOp,
          { upsert: true }
        );
        const fresh = parseWalletDoc(await dbPlayers.findOne({ _id: playerId }));
        applyParsedWallet(target, fresh);
      } catch (dbErr) {
        socket.emit('equipResult', Object.assign({ ok: false, message: 'Store unavailable, try again.' }, walletPayloadFields(target)));
        return;
      }
    } else {
      target.loadout = normalizeLoadout(target.loadout, target.inventory);
      target.loadout.equippedSkin = item.id;
      target.equippedSkin = item.id;
      const chosenGender = requestedGender || (item.id === FEMALE_STARTER_ID ? 'female' : (item.id === MALE_STARTER_ID ? 'male' : null));
      if (chosenGender && !target.genderLocked) {
        target.gender = chosenGender;
        target.genderLocked = true;
      }
    }

    if (player) {
      player.equippedSkin = item.id;
      player.skinId = item.id;
      if (player.loadout) player.loadout.equippedSkin = item.id;
      syncWalletFromPlayer(player, socket.id);
    }

    socket.emit('equipResult', Object.assign({
      ok: true,
      itemId: item.id,
      slot: 'equippedSkin'
    }, walletPayloadFields(target)));
    emitWallet(socket, target);
    if (player && player.roomName) {
      player.equippedSkin = item.id;
      if (player.loadout) player.loadout.equippedSkin = item.id;
      io.to(player.roomName).emit('playerSkinUpdated', {
        id: socket.id,
        playerId: player.playerId,
        equippedSkin: item.id,
        skinId: item.id,
        loadout: player.loadout,
        player: publicPlayerPayload(player, socket.id)
      });
      io.to(player.roomName).emit('stateUpdate', buildStateUpdatePayload(player.roomName));
    }
  });

  socket.on('buySkin', async (payload) => {
    console.log('[buy-hit]', payload);
    await handleStorePurchase(socket, payload);
  });

  socket.on('leaveGame', () => {
    const player = players[socket.id];
    if (!player) return;

    const roomName = player.roomName;
    socket.leave(roomName);
    syncWalletFromPlayer(player, socket.id);
    if (dbPlayers && player.playerId) {
      persistNormalizedWallet(player.playerId, wallets[socket.id]).catch(() => { });
    }
    delete players[socket.id];
    reassignHostIfNeeded(roomName, socket.id);
    cleanupEmptyRoom(roomName);

    io.to(roomName).emit('playerLeft', socket.id);
    sendRadarAfterStateChange();
    broadcastLeaderboard(roomName);
    emitWallet(socket, wallets[socket.id]);
  });

  socket.on('disconnect', () => {
    const player = players[socket.id];
    if (player) {
      const roomName = player.roomName;
      syncWalletFromPlayer(player, socket.id);
      if (dbPlayers && player.playerId) {
        persistNormalizedWallet(player.playerId, wallets[socket.id]).catch(() => { });
      }
      delete players[socket.id];
      delete wallets[socket.id];
      reassignHostIfNeeded(roomName, socket.id);
      cleanupEmptyRoom(roomName);

      io.to(roomName).emit('playerLeft', socket.id);
      sendRadarAfterStateChange();
      broadcastLeaderboard(roomName);
    } else {
      delete wallets[socket.id];
    }
  });
});

// ===========================================================================
// Phase 1 — Hitscan "Teleport" Shooting Engine (replaces tickBullets())
// ===========================================================================

function normalizeAimVector(aim) {
  let dirX, dirY, dirZ;
  if (typeof aim.dz === 'number' && Number.isFinite(aim.dz)) {
    dirX = aim.dx;
    dirY = aim.dy;
    dirZ = aim.dz;
  } else {
    dirX = aim.dx;
    dirY = 0;
    dirZ = aim.dy;
  }

  const length = Math.hypot(dirX, dirY, dirZ);
  if (!Number.isFinite(length) || length < 0.000001) return { x: 1, y: 0, z: 0 };
  return {
    x: dirX / length,
    y: dirY / length,
    z: dirZ / length
  };
}

// Returns 'out' when the point escapes the playable zone, 'wall' when a map
// wall/building box blocks the shot, 'prop' for a loose world prop, else null.
function hitscanBlockedByGeometry(x, y, z, zone, zoneId) {
  if (x < zone.minX || x > zone.maxX || z < zone.minZ || z > zone.maxZ) return 'out';
  if (y < HITSCAN_MIN_Y || y > HITSCAN_MAX_Y) return 'out';

  for (const obj of map) {
    const withinXZ =
      x >= obj.x && x <= obj.x + obj.width &&
      z >= obj.y && z <= obj.y + obj.height;
    if (!withinXZ) continue;
    const obstacleHeight = obj.type === 'glass' ? GLASS_HEIGHT : WALL_HEIGHT;
    if (y <= obstacleHeight) return 'wall';
  }

  for (const prop of getPropsForZone(zoneId)) {
    if (
      x >= prop.x && x <= prop.x + prop.width &&
      z >= prop.y && z <= prop.y + prop.height &&
      y <= PROP_HEIGHT
    ) {
      return 'prop';
    }
  }
  return null;
}

// Big cylinder hitbox for the 12x scaled skeleton ghoul: 25 units wide,
// 45 units tall from its feet (with 5 units of slop below).
function hitscanGhoulHit(x, y, z) {
  for (const [npcId, npc] of Object.entries(npcs)) {
    if (!npc) continue;
    const horizDist = Math.hypot(x - npc.x, z - npc.z);
    const npcBaseY = typeof npc.y === 'number' ? npc.y : 0;
    if (horizDist <= GHOUL_HITBOX_RADIUS && y >= npcBaseY - 5 && y <= npcBaseY + GHOUL_HITBOX_HEIGHT) {
      return { npcId, npc };
    }
  }
  return null;
}

function segmentIntersectsAABB(p0, p1, minX, maxX, minY, maxY, minZ, maxZ) {
  if (p1.x >= minX && p1.x <= maxX && p1.y >= minY && p1.y <= maxY && p1.z >= minZ && p1.z <= maxZ) return true;
  if (p0.x >= minX && p0.x <= maxX && p0.y >= minY && p0.y <= maxY && p0.z >= minZ && p0.z <= maxZ) return true;

  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const dz = p1.z - p0.z;

  let tmin = 0.0;
  let tmax = 1.0;

  if (Math.abs(dx) > 1e-7) {
    let t1 = (minX - p0.x) / dx;
    let t2 = (maxX - p0.x) / dx;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  } else if (p0.x < minX || p0.x > maxX) {
    return false;
  }

  if (Math.abs(dy) > 1e-7) {
    let t1 = (minY - p0.y) / dy;
    let t2 = (maxY - p0.y) / dy;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  } else if (p0.y < minY || p0.y > maxY) {
    return false;
  }

  if (Math.abs(dz) > 1e-7) {
    let t1 = (minZ - p0.z) / dz;
    let t2 = (maxZ - p0.z) / dz;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  } else if (p0.z < minZ || p0.z > maxZ) {
    return false;
  }

  return tmin <= tmax && tmax >= 0 && tmin <= 1;
}

// Player hitbox:
// - If disguised: strictly against targetPlayer.disguise.hitbox (width, height, depth)
//   anchored at the player's ground Y position. Shots in empty air above/beside miss.
// - If not disguised: sphere/capsule around humanoid body centre (eye height - 4).
function hitscanPlayerHit(x, y, z, shooterId, roomName, victimRole, prevX, prevY, prevZ) {
  const p0 = {
    x: typeof prevX === 'number' ? prevX : x,
    y: typeof prevY === 'number' ? prevY : y,
    z: typeof prevZ === 'number' ? prevZ : z
  };
  const p1 = { x, y, z };

  for (const [id, target] of Object.entries(players)) {
    if (id === shooterId || !target.alive) continue;
    if (target.roomName !== roomName) continue;
    if (target.role !== victimRole) continue;

    // Disguised Prop check
    if (target.disguise && typeof target.disguise === 'object' && target.disguise.hitbox) {
      const hb = target.disguise.hitbox;
      const width = (typeof hb.width === 'number' && Number.isFinite(hb.width)) ? hb.width : 1.0;
      const height = (typeof hb.height === 'number' && Number.isFinite(hb.height)) ? hb.height : 1.0;
      const depth = (typeof hb.depth === 'number' && Number.isFinite(hb.depth)) ? hb.depth : 1.0;

      const eyeH = Math.max(2.0, Math.min(PLAYER_EYE_LEVEL, height * 0.85));
      let groundY = 0;
      if (typeof target.groundY === 'number' && Number.isFinite(target.groundY)) {
        groundY = target.groundY;
      } else if (typeof target.y === 'number' && Number.isFinite(target.y)) {
        groundY = target.y >= eyeH ? target.y - eyeH : target.y;
      }

      const halfW = width / 2;
      const halfD = depth / 2;
      const yaw = (typeof target.yaw === 'number') ? target.yaw : ((typeof target.rotation === 'number') ? target.rotation : 0);
      let hitBox = false;

      if (Math.abs(yaw) > 0.0001) {
        const cos = Math.cos(-yaw);
        const sin = Math.sin(-yaw);

        const dx0 = p0.x - target.x;
        const dz0 = p0.z - target.z;
        const lx0 = dx0 * cos - dz0 * sin;
        const lz0 = dx0 * sin + dz0 * cos;

        const dx1 = p1.x - target.x;
        const dz1 = p1.z - target.z;
        const lx1 = dx1 * cos - dz1 * sin;
        const lz1 = dx1 * sin + dz1 * cos;

        hitBox = segmentIntersectsAABB(
          { x: lx0, y: p0.y, z: lz0 },
          { x: lx1, y: p1.y, z: lz1 },
          -halfW, halfW,
          groundY, groundY + height,
          -halfD, halfD
        );
      } else {
        hitBox = segmentIntersectsAABB(
          p0,
          p1,
          target.x - halfW, target.x + halfW,
          groundY, groundY + height,
          target.z - halfD, target.z + halfD
        );
      }

      if (hitBox) {
        return id;
      }
      // Shots passing through empty air above/beside disguised prop must NEVER hit the hidden humanoid hitbox
      continue;
    }

    // Undisguised: Fall back to normal humanoid hitbox
    const playerY = typeof target.y === 'number' ? target.y : PLAYER_EYE_LEVEL;
    const bodyY = playerY - 4;
    const dx = x - target.x;
    const dy = y - bodyY;
    const dz = z - target.z;
    const dist3D = Math.hypot(dx, dy, dz);
    const horizDist = Math.hypot(dx, dz);
    if (dist3D <= PLAYER_RADIUS + BULLET_RADIUS || (horizDist <= PLAYER_RADIUS + BULLET_RADIUS && Math.abs(dy) <= 12)) {
      return id;
    }
  }
  return null;
}

// The heart of Phase 1: step along the invisible ray one HITSCAN_STEP at a
// time, instantly, and stop at whatever is touched first.
function castHitscanRay(shooterId, origin, dir, roomName, victimRole, isKnife) {
  const zone = zoneForRoomName(roomName);
  const maxRange = isKnife ? HITSCAN_RANGE_KNIFE : HITSCAN_RANGE_BULLET;
  const steps = Math.ceil(maxRange / HITSCAN_STEP);

  let x = origin.x;
  let y = origin.y;
  let z = origin.z;
  let prevX = x;
  let prevY = y;
  let prevZ = z;

  for (let i = 0; i < steps; i++) {
    prevX = x; prevY = y; prevZ = z;
    x += dir.x * HITSCAN_STEP;
    y += dir.y * HITSCAN_STEP;
    z += dir.z * HITSCAN_STEP;

    const blocked = hitscanBlockedByGeometry(x, y, z, zone, zone.id);
    if (blocked) {
      // Stop the impact point on the last clean step so the tracer does not
      // burrow inside the wall/prop it just smacked.
      return { type: blocked, point: { x: prevX, y: prevY, z: prevZ } };
    }

    const ghoul = hitscanGhoulHit(x, y, z);
    if (ghoul) {
      return { type: 'npc', npcId: ghoul.npcId, npc: ghoul.npc, point: { x, y, z } };
    }

    const victimId = hitscanPlayerHit(x, y, z, shooterId, roomName, victimRole, prevX, prevY, prevZ);
    if (victimId) {
      return { type: 'player', victimId, point: { x, y, z } };
    }
  }

  // Reached max travel distance without touching anything.
  return { type: 'faded', point: { x, y, z } };
}

// Damage resolution happens synchronously inside the same socket packet that
// carried the shot — "teleport" in the truest sense.
function applyHitscanHit(hit, ctx) {
  if (!hit) return;
  if (hit.type === 'wall' || hit.type === 'prop' || hit.type === 'out' || hit.type === 'faded') return;

  const killer = players[ctx.ownerId];

  if (hit.type === 'npc') {
    const npc = hit.npc;
    const killed = registerNPCHit(npc);

    io.to(ctx.roomName).emit('npcHit', {
      npcId: npc.id,
      hitsTaken: npc.hitsTaken,
      maxHits: npc.maxHits,
      health: npc.health,
      isKnife: ctx.isKnife
    });

    if (killed) killNPC(hit.npcId, npc, ctx.roomName, ctx.ownerId);

    io.to(ctx.roomName).emit('stateUpdate', buildStateUpdatePayload(ctx.roomName));
    sendRadarAfterStateChange();
    if (killed) broadcastLeaderboard(ctx.roomName);
    return;
  }

  if (hit.type !== 'player') return;

  const victim = players[hit.victimId];
  if (!victim || !victim.alive) return;

  if (typeof victim.health !== 'number') {
    victim.health = victim.role === 'hunter' ? HUNTER_MAX_HEALTH : PROP_MAX_HEALTH;
  }
  victim.health -= ctx.damage;
  victim.hp = victim.health;
  victim.lastDamagedAt = Date.now();
  if (victim.role === 'hunter') {
    victim.isPassiveHealing = false;
  } else if (victim.role === 'prop' && victim.isPropHealing) {
    victim.isPropHealing = false;
    victim.healCooldownUntil = Date.now() + PROP_ACTIVE_HEAL_COOLDOWN_MS;
    if (hit.victimId && io && io.to) {
      io.to(hit.victimId).emit('healInterrupted');
    }
  }

  const wasDisguised = victim.isProp || Boolean(victim.disguise);

  if (wasDisguised) {
    victim.isProp = false;
    victim.propId = null;
    victim.disguise = null;
    victim.currentDisguiseName = null;
    victim.disguiseBrokenAt = Date.now();

    io.to(hit.victimId).emit('disguiseBroken', { health: victim.health });
    io.to(victim.roomName).emit('playerDisguised', {
      id: victim.id || hit.victimId,
      disguise: null,
      isProp: false,
      propId: null,
      propType: null
    });
  }

  if (ctx.isKnife) {
    io.to(hit.victimId).emit('hit', { health: Math.max(0, victim.health) });

    if (victim.health <= 0) {
      victim.health = 0;
      victim.hp = 0;
      victim.alive = false;
      victim.isProp = false;
      victim.propId = null;
      victim.disguise = null;
      victim.currentDisguiseName = null;
      victim.isPropHealing = false;
      victim.isPassiveHealing = false;
      victim.healCooldownUntil = 0;

      if (killer) {
        killer.score = (killer.score || 0) + HUNTER_KILL_SCORE;
        killer.coins = (killer.coins || 0) + HUNTER_KILL_COINS;
        syncWalletFromPlayer(killer, ctx.ownerId);
        if (dbPlayers && killer.playerId) {
          dbPlayers.updateOne({ _id: killer.playerId }, { $inc: { coins: HUNTER_KILL_COINS } }).catch(() => { });
        }
        emitWallet(io.sockets.sockets.get(ctx.ownerId), killer);
      }

      io.to(hit.victimId).emit('died');
      broadcastLeaderboard(victim.roomName);
      checkWinConditions(victim.roomName);
    }

    io.to(victim.roomName).emit('stateUpdate', buildStateUpdatePayload(victim.roomName));
    sendRadarAfterStateChange();
    return;
  }

  if (victim.health <= 0) {
    victim.alive = false;
    victim.isProp = false;
    victim.propId = null;
    victim.disguise = null;
    victim.currentDisguiseName = null;
    victim.health = 0;
    victim.hp = 0;
    victim.isPropHealing = false;
    victim.isPassiveHealing = false;
    victim.healCooldownUntil = 0;

    if (killer) {
      killer.score = (killer.score || 0) + HUNTER_KILL_SCORE;
      killer.coins = (killer.coins || 0) + HUNTER_KILL_COINS;
      syncWalletFromPlayer(killer, ctx.ownerId);
      if (dbPlayers && killer.playerId) {
        dbPlayers.updateOne({ _id: killer.playerId }, { $inc: { coins: HUNTER_KILL_COINS } }).catch(() => { });
      }
      emitWallet(io.sockets.sockets.get(ctx.ownerId), killer);
    }

    io.to(hit.victimId).emit('died');
    broadcastLeaderboard(victim.roomName);
    checkWinConditions(victim.roomName);
  } else {
    io.to(hit.victimId).emit('hit', {
      health: victim.health,
      disguiseBroken: wasDisguised
    });
  }

  io.to(victim.roomName).emit('stateUpdate', buildStateUpdatePayload(victim.roomName));
  sendRadarAfterStateChange();
}

function tickNPCs() {
  const now = Date.now();
  const npcDamageRooms = new Set();
  const eliminationRooms = new Set();

  for (const [npcId, npc] of Object.entries(npcs)) {
    if (!npc || !Array.isArray(npc.waypoints) || npc.waypoints.length === 0) continue;

    if (typeof npc.currentWaypoint !== 'number' || npc.currentWaypoint < 0 || npc.currentWaypoint >= npc.waypoints.length) {
      npc.currentWaypoint = 0;
    }

    const patrolSpeed = typeof npc.speed === 'number' ? npc.speed : 6;
    const chaseSpeed = patrolSpeed * 1.5;

    let target = npc.targetId ? players[npc.targetId] : null;
    if (target) {
      const targetRoom = getRoomState(target.roomName);
      const npcRoom = npcRooms.get(npc.id);
      if (!target.alive || !targetRoom || targetRoom.state !== 'playing' || (npcRoom && target.roomName !== npcRoom)) {
        target = null;
      }
    }
    if (!target && npc.targetId) {
      npc.targetId = null;
      if (npc.state === 'chasing') {
        npc.state = 'patrolling';
        npc.currentWaypoint = 0;
        const npcRoom = npcRooms.get(npc.id);
        if (npcRoom) io.to(npcRoom).emit('npcStateChange', { npcId: npc.id, state: 'patrolling' });
      }
    }

    const homeX = npc.waypoints[0].x;
    const homeZ = npc.waypoints[0].z;
    const distFromHome = Math.hypot(npc.x - homeX, npc.z - homeZ);

    if (npc.state === 'chasing' && distFromHome > NPC_LEASH_RADIUS) {
      npc.isLeashing = true;
      npc.state = 'returning';
      npc.targetId = null;
      target = null;
      npc.currentWaypoint = 0;
      const npcRoom = npcRooms.get(npc.id);
      if (npcRoom) io.to(npcRoom).emit('npcStateChange', { npcId: npc.id, state: 'returning' });
    }

    let closest = null;
    let closestId = null;
    let closestDist = Infinity;
    const boundRoom = npc.state === 'chasing' ? (npcRooms.get(npc.id) || null) : null;

    for (const [id, player] of Object.entries(players)) {
      if (!player.alive) continue;
      if (boundRoom && player.roomName !== boundRoom) continue;
      if (getRoomState(player.roomName)?.state !== 'playing') continue;

      const d = Math.hypot(player.x - npc.x, player.z - npc.z);
      if (d < closestDist) {
        closestDist = d;
        closest = player;
        closestId = id;
      }
    }

    if (npc.state === 'patrolling' && !npc.isLeashing && closest && closestDist <= 300) {
      npc.state = 'chasing';
      npc.targetId = closestId;
      npcRooms.set(npc.id, closest.roomName);
      target = closest;
      io.to(closest.roomName).emit('npcAggro', { npcId: npc.id, targetId: closestId });
    }

    if (npc.state === 'chasing' && target) {
      const dx = target.x - npc.x;
      const dz = target.z - npc.z;
      const dist = Math.hypot(dx, dz);
      const stopDist = 30 - 5;

      if (dist > stopDist) {
        const step = Math.min(chaseSpeed, dist - stopDist);
        npc.x += (dx / dist) * step;
        npc.z += (dz / dist) * step;
      }
    } else if (npc.state === 'returning') {
      const dx = homeX - npc.x;
      const dz = homeZ - npc.z;
      const dist = Math.hypot(dx, dz);

      if (dist <= patrolSpeed) {
        npc.x = homeX;
        npc.z = homeZ;
        npc.state = 'exhausted_heavy';
        npc.currentWaypoint = 0;
        const npcRoom = npcRooms.get(npc.id);
        if (npcRoom) io.to(npcRoom).emit('npcStateChange', { npcId: npc.id, state: 'exhausted_heavy' });

        scheduleNPCRecovery(npc.id, () => {
          if (npcs[npc.id] !== npc || npc.state !== 'exhausted_heavy') return;
          npc.state = 'exhausted_slow';
          if (npcRooms.get(npc.id)) io.to(npcRooms.get(npc.id)).emit('npcStateChange', { npcId: npc.id, state: 'exhausted_slow' });

          scheduleNPCRecovery(npc.id, () => {
            if (npcs[npc.id] !== npc || npc.state !== 'exhausted_slow') return;
            npc.state = 'patrolling';
            npc.isLeashing = false;
            npc.currentWaypoint = 0;
            if (npcRooms.get(npc.id)) io.to(npcRooms.get(npc.id)).emit('npcStateChange', { npcId: npc.id, state: 'patrolling' });
          }, 3500);
        }, 3500);
      } else {
        npc.x += (dx / dist) * patrolSpeed;
        npc.z += (dz / dist) * patrolSpeed;
      }
    } else if (npc.state === 'patrolling') {
      const wp = npc.waypoints[npc.currentWaypoint];
      if (wp) {
        const dx = wp.x - npc.x;
        const dz = wp.z - npc.z;
        const dist = Math.hypot(dx, dz);

        if (dist < patrolSpeed || dist === 0) {
          npc.x = wp.x;
          npc.z = wp.z;
          npc.currentWaypoint = (npc.currentWaypoint + 1) % npc.waypoints.length;
          npc.isLeashing = false;
        } else {
          npc.x += (dx / dist) * patrolSpeed;
          npc.z += (dz / dist) * patrolSpeed;
        }
      }
    }

    if (npc.state !== 'chasing' || !target) continue;
    const strikeDist = Math.hypot(target.x - npc.x, target.z - npc.z);
    if (strikeDist > 30) continue;
    if (now - (npc.lastAttackAt || 0) < 1000) continue;

    npc.lastAttackAt = now;
    if (typeof target.health !== 'number') target.health = 100;
    if (typeof target.npcStrikes !== 'number') target.npcStrikes = 0;

    target.npcStrikes += 1;
    target.health -= 17;
    target.hp = target.health;
    target.lastDamagedAt = Date.now();
    if (target.role === 'hunter') {
      target.isPassiveHealing = false;
    } else if (target.role === 'prop' && target.isPropHealing) {
      target.isPropHealing = false;
      target.healCooldownUntil = Date.now() + PROP_ACTIVE_HEAL_COOLDOWN_MS;
      io.to(npc.targetId).emit('healInterrupted');
    }
    const lethal = target.npcStrikes >= 6 || target.health <= 0;

    npcDamageRooms.add(target.roomName);
    io.to(target.roomName).emit('npcAttack', { npcId: npc.id });

    if (lethal) {
      target.health = 0;
      target.hp = 0;
      target.alive = false;
      target.isProp = false;
      target.propId = null;
      target.npcStrikes = 0;
      resetPlayerHealState(target);

      io.to(npc.targetId).emit('hit', { health: 0, wasMelee: true, fromNpc: true });
      io.to(npc.targetId).emit('died');
      eliminationRooms.add(target.roomName);

      npc.targetId = null;
      npc.state = 'patrolling';
      npc.currentWaypoint = 0;
      io.to(target.roomName).emit('npcStateChange', { npcId: npc.id, state: 'patrolling' });
    } else {
      io.to(npc.targetId).emit('hit', { health: target.health, wasMelee: true });
    }
  }

  for (const roomName of npcDamageRooms) {
    io.to(roomName).emit('stateUpdate', buildStateUpdatePayload(roomName));
  }
  if (eliminationRooms.size > 0) {
    sendRadarAfterStateChange();
    for (const roomName of eliminationRooms) {
      broadcastLeaderboard(roomName);
      checkWinConditions(roomName);
    }
  }
}

function tickLoot() {
  let stateChanged = false;
  const stateRooms = new Set();

  for (const [playerId, player] of Object.entries(players)) {
    const roomState = getRoomState(player.roomName);
    if (!player.alive || !roomState || roomState.state !== 'playing') continue;

    for (const [lootId, drop] of Object.entries(lootDrops)) {
      if (!drop || drop.roomName !== player.roomName) continue;

      const dist = Math.hypot(player.x - drop.x, player.z - drop.z);
      if (dist < PLAYER_RADIUS + 10) {
        player.coins = (player.coins || 0) + drop.value;
        syncWalletFromPlayer(player, playerId);

        if (dbPlayers && player.playerId) {
          dbPlayers.updateOne(
            { _id: player.playerId },
            { $inc: { coins: drop.value } }
          ).catch(() => { });
        }

        delete lootDrops[lootId];
        stateChanged = true;
        stateRooms.add(player.roomName);

        const playerSocket = io.sockets.sockets.get(playerId);
        if (playerSocket) {
          emitWallet(playerSocket, player);
          playerSocket.emit('lootCollected', drop.value);
        }
      }
    }
  }

  if (stateChanged) {
    for (const roomName of stateRooms) {
      io.to(roomName).emit('stateUpdate', buildStateUpdatePayload(roomName));
    }
  }
}

function tickHealing(dt, now) {
  for (const player of Object.values(players)) {
    if (!player || !player.alive) {
      if (player) {
        player.isPropHealing = false;
        player.isPassiveHealing = false;
      }
      continue;
    }
    const rs = getRoomState(player.roomName);
    if (!rs || rs.state !== 'playing') {
      player.isPropHealing = false;
      player.isPassiveHealing = false;
      continue;
    }

    if (player.role === 'hunter') {
      const maxHp = HUNTER_MAX_HEALTH;
      const canPassiveHeal = player.health < maxHp &&
        (now - (player.lastDamagedAt || 0) >= HUNTER_PASSIVE_HEAL_DELAY_MS) &&
        (now - (player.lastAttackedAt || 0) >= HUNTER_PASSIVE_HEAL_DELAY_MS);

      if (canPassiveHeal) {
        player.isPassiveHealing = true;
        player.health = Math.min(maxHp, player.health + HUNTER_PASSIVE_HEAL_RATE * dt);
        player.hp = player.health;
      } else {
        player.isPassiveHealing = false;
      }
    } else if (player.role === 'prop') {
      const maxHp = PROP_MAX_HEALTH;
      if (player.isPropHealing) {
        const timeRemaining = Math.max(0, (player.healEndTime || now) - (now - dt * 1000));
        const effectiveDt = Math.min(dt, timeRemaining / 1000);
        player.health = Math.min(maxHp, player.health + PROP_ACTIVE_HEAL_RATE * effectiveDt);
        player.hp = player.health;

        if (player.health >= maxHp || now >= (player.healEndTime || 0)) {
          player.health = Math.min(maxHp, player.health);
          player.hp = player.health;
          player.isPropHealing = false;
          player.healCooldownUntil = now + PROP_ACTIVE_HEAL_COOLDOWN_MS;
        }
      }
    }
  }
}

let lastHealingTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min(0.1, (now - lastHealingTick) / 1000);
  lastHealingTick = now;

  tickHealing(dt, now);
  tickNPCs();
  tickLoot();

  const activeRooms = new Set();
  Object.values(players).forEach(p => {
    if (p.roomName) activeRooms.add(p.roomName);
  });
  for (const r of activeRooms) {
    io.to(r).emit('stateUpdate', buildStateUpdatePayload(r));
  }
}, TICK_RATE);

function tickPropSurvival() {
  const roomsScored = new Set();

  for (const [id, player] of Object.entries(players)) {
    if (player.role === 'prop' && player.alive && getRoomState(player.roomName)?.state === 'playing') {
      player.score = (player.score || 0) + PROP_SURVIVAL_SCORE;
      player.coins = (player.coins || 0) + PROP_SURVIVAL_COINS;
      if (dbPlayers && player.playerId) {
        dbPlayers.updateOne({ _id: player.playerId }, { $inc: { coins: PROP_SURVIVAL_COINS } }).catch(() => { });
      }
      const sock = io.sockets.sockets.get(id);
      syncWalletFromPlayer(player, id);
      if (sock) emitWallet(sock, player);
      roomsScored.add(player.roomName);
    }
  }

  for (const roomName of roomsScored) {
    broadcastLeaderboard(roomName);
  }
}

setInterval(tickPropSurvival, PROP_SURVIVAL_INTERVAL);

async function connectDatabase() {
  const client = new MongoClient(MONGO_URI, {});
  await client.connect();
  dbPlayers = client.db('prophunt').collection('players');
  console.log('MongoDB connected — persistent wallets enabled (db: prophunt, collection: players)');
}

async function startServer() {
  try {
    await connectDatabase();
  } catch (err) {
    console.error('MongoDB connection failed — falling back to in-memory wallets:', err.message);
    dbPlayers = null;
  }

  // Crucial for Render: Allows the cloud to assign its own port, or defaults to 3000 locally
  const serverPort = process.env.PORT || (typeof PORT !== 'undefined' ? PORT : 3000);

  server.listen(serverPort, () => {
    console.log(`PropHunt.io Ghost Town server running on port ${serverPort}`);
    console.log(`Map size: ${typeof WORLD_WIDTH !== 'undefined' ? WORLD_WIDTH : 'Unknown'}x${typeof WORLD_HEIGHT !== 'undefined' ? WORLD_HEIGHT : 'Unknown'}`);
  });
}

if (require.main === module) {
  startServer();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    app,
    server,
    io,
    startServer,
    MAP_DISGUISE_PROPS,
    RESOLVED_MAP_DISGUISE_PROPS,
    getDisguisePropsForMap,
    scanPublicGlbDirectory,
    initMapDisguiseProps,
    DEFAULT_EQUIPPED_LOADOUT,
    cloneEquippedLoadout,
    isLegendaryWeapon,
    sanitizePropEquippedLoadout,
    normalizeEquippedLoadout,
    assignPlayerRoleWeapons,
    parseWalletDoc,
    defaultWallet,
    STORE_ITEMS
  };
}
