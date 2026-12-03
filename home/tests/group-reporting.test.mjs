import test from 'node:test';import assert from 'node:assert/strict';
import {selectReference} from '../group-reporting.mjs';
test('any fresh speaker can be reference and a quiet one is replaced',()=>{
 const selected=[{id:'A'},{id:'B'}],reports={A:{last:{epoch:1,receivedAt:100,event:'playing'}},B:{last:{epoch:1,receivedAt:200,event:'playing'}}};
 assert.equal(selectReference(null,'B',reports,selected,1,200),'B');
 assert.equal(selectReference('B','A',reports,selected,1,210),'B');
 assert.equal(selectReference('B','A',reports,selected,1,4000),'A');
 assert.equal(selectReference('B','A',reports,[selected[0]],1,210),'A');
 assert.equal(selectReference('B','A',reports,selected,2,210),'A');
 reports.B.last.event='ended';assert.equal(selectReference('B','A',reports,selected,1,210),'A');
});
