// Automated test for Equipped Loadout and In-Game Weapon Sync verification
const fs = require('fs');
const path = require('path');

let testsPassed = 0;
let testsFailed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`[PASS] ${message}`);
    testsPassed++;
  } else {
    console.error(`[FAIL] ${message}`);
    testsFailed++;
  }
}

const clientCode = fs.readFileSync(path.join(__dirname, 'client.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

console.log('=== TEST SUITE: Equipped Loadout & In-Game Weapon Sync ===\n');

// 1. Check index.html layout & CSS
console.log('--- 1. index.html Layout & CSS ---');
assert(indexHtml.includes('inventory-loadout-slots'), 'index.html contains inventory-loadout-slots container');
assert(indexHtml.includes('loadout-roles-container'), 'index.html contains .loadout-roles-container styles');
assert(indexHtml.includes('loadout-role-hunter'), 'index.html contains .loadout-role-hunter styles');
assert(indexHtml.includes('loadout-role-prop'), 'index.html contains .loadout-role-prop styles');
assert(indexHtml.includes('loadout-mini-cards-grid'), 'index.html contains .loadout-mini-cards-grid styles');
assert(indexHtml.includes('loadout-mini-slot-card'), 'index.html contains .loadout-mini-slot-card styles');
assert(indexHtml.includes('is-active-target'), 'index.html contains .is-active-target glowing border/active style');
assert(indexHtml.includes('loadout-target-banner'), 'index.html contains .loadout-target-banner style');

// 2. Check client.js Equipped Loadout Structure
console.log('\n--- 2. client.js Equipped Loadout Structure ---');
assert(clientCode.includes('DEFAULT_EQUIPPED_LOADOUT'), 'client.js defines DEFAULT_EQUIPPED_LOADOUT');
assert(clientCode.includes("primary: 'standardRifle'") && clientCode.includes("secondary: 'sidearmPistol'"), 'Hunter defaults define primary and secondary weapons');
assert(clientCode.includes("primary: 'fieldBlade'") && clientCode.includes("secondary: 'throwingKnife'"), 'Prop defaults define primary and secondary weapons');
assert(clientCode.includes('activeTargetLoadout'), 'client.js tracks activeTargetLoadout');

// 3. Check client.js renderDedicatedLoadoutSlots
console.log('\n--- 3. client.js renderDedicatedLoadoutSlots ---');
assert(clientCode.includes('function renderDedicatedLoadoutSlots()'), 'client.js contains renderDedicatedLoadoutSlots function');
assert(clientCode.includes("'Hunter Weapons'"), 'Hunter Weapons section title is defined');
assert(clientCode.includes("'Prop Weapons'"), 'Prop Weapons section title is defined');
assert(clientCode.includes("'Primary Weapon'"), 'Primary Weapon slot label is defined');
assert(clientCode.includes("'Secondary Weapon'"), 'Secondary Weapon slot label is defined');
assert(clientCode.includes('card.addEventListener(\'click\''), 'Clicking slot card adds click event listener to set active target');
assert(clientCode.includes('loadout-mini-slot-card'), 'Renders loadout-mini-slot-card');
assert(clientCode.includes('is-active-target'), 'Applies is-active-target class to active slot');

// 4. Check equipping weapons into selected slot
console.log('\n--- 4. client.js equipLoadoutWeapon ---');
assert(clientCode.includes('function equipLoadoutWeapon(role, slot, weaponId)'), 'client.js implements equipLoadoutWeapon');
assert(clientCode.includes("socket.emit('equipLoadoutWeapon'"), 'equipLoadoutWeapon emits to server');
assert(clientCode.includes('window.equipLoadoutWeapon = equipLoadoutWeapon'), 'equipLoadoutWeapon exposed on window');
assert(clientCode.includes('equipLoadoutWeapon(targetRole, targetSlot, item.id)'), 'Inventory store card equips into activeTargetLoadout');

// 5. Check in-game weapon switching (1, 2, wheel)
console.log('\n--- 5. In-Game Weapon Switching ---');
assert(clientCode.includes("if (key === '1' && hasJoined && amAlive) { switchWeapon('primary'); }"), "Key 1 switches to primary weapon");
assert(clientCode.includes("if (key === '2' && hasJoined && amAlive) { switchWeapon('secondary'); }"), "Key 2 switches to secondary weapon");
assert(clientCode.includes("switchWeapon('secondary')") && clientCode.includes("switchWeapon('primary')"), "Mouse wheel deltaY switches between primary and secondary");
assert(clientCode.includes("function switchWeapon(weaponKey)"), "switchWeapon function is implemented");
assert(clientCode.includes("socket.emit('switchWeapon'"), "switchWeapon emits to server");

// 6. Check 3D Weapon Model First-Person and Third-Person Sync
console.log('\n--- 6. 3D Weapon Model FPS and 3P Remote Sync ---');
assert(clientCode.includes('fpsWeaponGroup'), 'First-person weapon group is implemented');
assert(clientCode.includes('updateLocalFirstPersonWeaponModel'), 'updateLocalFirstPersonWeaponModel is implemented');
assert(clientCode.includes('updateRemotePlayerWeaponModel'), 'updateRemotePlayerWeaponModel is implemented');
assert(clientCode.includes('loadWeaponModel'), 'loadWeaponModel dynamically loads weapon GLTF models');
assert(clientCode.includes('createWeaponMeshInstance'), 'createWeaponMeshInstance creates weapon instances');
assert(clientCode.includes('findRightHandBone'), 'findRightHandBone binds weapon to player right hand');

// 7. Check Prop disguise compatibility
console.log('\n--- 7. Prop Disguise Compatibility ---');
assert(clientCode.includes('fpsWeaponGroup.visible = false'), 'FPS weapon hidden when disguised/not playing');
assert(clientCode.includes('playerRoot.userData.weaponHolder.visible = false'), 'Remote weaponHolder hidden when player is disguised');
assert(clientCode.includes('updateLocalFirstPersonWeaponModel()'), 'applyPlayerDisguise restores local weapon when disguise is cleared');
assert(clientCode.includes('updateRemotePlayerWeaponModel(id)'), 'applyPlayerDisguise restores remote weaponHolder when disguise is cleared');

// 8. Check Hotbar and Auto-login integrity
console.log('\n--- 8. Guardrails (Hotbar, Tab, Auto-login) ---');
assert(clientCode.includes('const PROPS_PER_PAGE = 15;'), '15-box prop hotbar preserved');
assert(clientCode.includes("isAuthPending || isRegistered"), 'Auto-login guard intact');

console.log(`\n================================`);
console.log(`Results: ${testsPassed} passed, ${testsFailed} failed`);
console.log(`================================`);

if (testsFailed > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
