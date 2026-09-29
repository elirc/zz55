import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadTypeScript } from './helpers/load-typescript.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));
const actor={userId:'employee',role:'EMPLOYEE'};
async function setup({ownerRole='EMPLOYEE',userId='employee',status='NOT_STARTED',remaining=false,missing=false,failAudit=false}={}){
 const calls=[];
 const task={id:'task',title:'Sign packet',ownerRole,status,employeeProfile:{id:'profile',userId,stage:'PREBOARDING',onboardingTasks:[{requiredForStage:'PREBOARDING',status:remaining?'NOT_STARTED':'COMPLETED'}]}};
 const mod=await loadTypeScript('src/services/onboardingService.ts',{root,stubs:{
 'bcryptjs':{default:{hash:()=>{throw Error('unexpected hash');}}},
 '@/repositories/onboardingRepository':{onboardingRepository:{findTaskById:async id=>{calls.push(['find',id]);return missing?null:task;},updateTaskStatus:async input=>{calls.push(['write',JSON.parse(JSON.stringify(input))]);return {...task,status:input.nextStatus};},updateEmployeeStage:async(...args)=>calls.push(['stage',...args])}},
 '@/repositories/auditLogRepository':{auditLogRepository:{create:async input=>{calls.push(['audit',JSON.parse(JSON.stringify(input))]);if(failAudit)throw Error('audit unavailable');}}},
 '@/repositories/jobRepository':{jobRepository:{enqueue:async(...args)=>calls.push(['job',...args])}}
 }});return {mod,calls};
}
test('owned employee task completes and actual stage rule advances with exact audit',async()=>{
 const {mod,calls}=await setup();const result=await mod.onboardingService.completeTask(actor,'task','COMPLETED');
 assert.equal(result.nextStage,'ORIENTATION');assert.deepEqual(calls,[['find','task'],['write',{taskId:'task',nextStatus:'COMPLETED'}],['stage','profile','ORIENTATION'],['audit',{actorUserId:'employee',action:'onboardingTask.status_changed',entityType:'OnboardingTask',entityId:'task',summary:'Moved task to COMPLETED.'}]]);
});
test('foreign profile and HR or IT assignment refuse before any mutation',async()=>{
 for(const input of [{userId:'foreign'},{ownerRole:'HR_MANAGER'},{ownerRole:'IT_SUPPORT'}]){
 const {mod,calls}=await setup(input);await assert.rejects(mod.onboardingService.completeTask(actor,'task','COMPLETED'),e=>e.statusCode===403&&e.code==='FORBIDDEN');assert.deepEqual(calls,[['find','task']]);}
});
test('real capability policy refuses billing role before lookup',async()=>{
 const {mod,calls}=await setup();await assert.rejects(mod.onboardingService.completeTask({...actor,role:'BILLING_ANALYST'},'task','COMPLETED'),e=>e.statusCode===403);assert.equal(calls.length,0);
});
test('missing task and illegal repeat completion use real404 and409 errors',async()=>{
 for(const [input,code] of [[{missing:true},404],[{status:'COMPLETED'},409]]){const {mod,calls}=await setup(input);await assert.rejects(mod.onboardingService.completeTask(actor,'task','COMPLETED'),e=>e.statusCode===code);assert.deepEqual(calls,[['find','task']]);}
});
test('remaining required work keeps stage and audit failure propagates after task write',async()=>{
 const {mod,calls}=await setup({remaining:true,failAudit:true});await assert.rejects(mod.onboardingService.completeTask(actor,'task','COMPLETED'),/audit unavailable/);assert.deepEqual(calls.map(c=>c[0]),['find','write','audit']);
});
