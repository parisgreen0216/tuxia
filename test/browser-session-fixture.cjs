// Test-only dependency injection: only the exact server origin is admitted.
// No production command-line switch or general private-address exception exists.
const network=require('../src/main/chapter-network.cjs');
const original=network.publicUrl,origins=new Set();
network.publicUrl=(value,options)=>origins.has(new URL(value).origin)?Promise.resolve(new URL(value)):original(value,options);
module.exports={allowFixture:value=>origins.add(new URL(value).origin)};
