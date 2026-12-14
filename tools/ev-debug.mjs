import * as R from '@dimforge/rapier3d-compat';
await R.init();
const w = new R.World({ x: 0, y: -9.8, z: 0 });
const ground = w.createCollider(R.ColliderDesc.cuboid(50, 0.5, 50).setTranslation(0, -0.5, 0));
const a = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 1, -5).setLinvel(0, 0, 20));
const ca = w.createCollider(R.ColliderDesc.cuboid(1, 0.5, 2).setActiveEvents(R.ActiveEvents.COLLISION_EVENTS), a);
const b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 1, 5));
const cb = w.createCollider(R.ColliderDesc.cuboid(1, 0.5, 2).setActiveEvents(R.ActiveEvents.COLLISION_EVENTS), b);
const q = new R.EventQueue(true); let n = 0;
for (let i = 0; i < 120; i++) { w.step(q); q.drainCollisionEvents((h1, h2, s) => { n++; if (n < 6) console.log('event', h1, h2, s, 'ca', ca.handle, 'cb', cb.handle, 'ground', ground.handle); }); }
console.log('total events', n);
// with additional mass props + density 0 as in sim
const w2 = new R.World({ x: 0, y: -9.8, z: 0 });
w2.createCollider(R.ColliderDesc.cuboid(50, 0.5, 50).setTranslation(0, -0.5, 0));
const a2 = w2.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 1, -5).setLinvel(0, 0, 20).setAdditionalMassProperties(180, { x: 0, y: 0, z: 0 }, { x: 50, y: 50, z: 50 }, { x: 0, y: 0, z: 0, w: 1 }));
w2.createCollider(R.ColliderDesc.cuboid(1, 0.5, 2).setDensity(0).setActiveEvents(R.ActiveEvents.COLLISION_EVENTS), a2);
const b2 = w2.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 1, 5).setAdditionalMassProperties(180, { x: 0, y: 0, z: 0 }, { x: 50, y: 50, z: 50 }, { x: 0, y: 0, z: 0, w: 1 }));
w2.createCollider(R.ColliderDesc.cuboid(1, 0.5, 2).setDensity(0).setActiveEvents(R.ActiveEvents.COLLISION_EVENTS), b2);
const q2 = new R.EventQueue(true); let n2 = 0;
for (let i = 0; i < 120; i++) { w2.step(q2); q2.drainCollisionEvents(() => n2++); }
console.log('density-0 events', n2, 'b2 moved to z', b2.translation().z.toFixed(2));
