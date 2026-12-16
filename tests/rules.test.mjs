// TEAM CALENDAR — Firestore 보안 규칙 테스트
// 실행: tests 폴더에서  npm install  →  npm test
// (Firebase 에뮬레이터가 실제 규칙 파일(../firestore.rules)을 불러와 검사합니다.)
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, query, where, orderBy,
         serverTimestamp, Timestamp, writeBatch } from "firebase/firestore";

const env = await initializeTestEnvironment({
  projectId: "team-calendar-test",
  firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8"), host: "127.0.0.1", port: 8080 }
});

let pass = 0, fail = 0;
async function t(name, fn){
  try{ await fn(); pass++; console.log("  ✓", name); }
  catch(e){ fail++; console.log("  ✗", name, "\n     ", e.message.split("\n")[0]); }
}

const T0 = Timestamp.fromDate(new Date("2026-12-01T00:00:00Z"));
function ev(owner, extra = {}){
  return { title:"회의", category:"meeting", ownerId:owner,
    startAt: Timestamp.fromDate(new Date("2026-12-16T00:00:00Z")), endAt: Timestamp.fromDate(new Date("2026-12-16T01:00:00Z")),
    startDate:"2026-12-16", endDate:"2026-12-16", allDay:false, location:"", memo:"",
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: owner,
    isDeleted:false, deletedAt:null, deletedBy:null, ...extra };
}
function user(name, role, active){ return { displayName:name, email:`${name}@test.com`, color:"#2563EB", role, active, createdAt:T0, updatedAt:T0 }; }

async function seed(){
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx=>{
    const db = ctx.firestore();
    await setDoc(doc(db,"users","admin"), user("admin","admin",true));
    await setDoc(doc(db,"users","alice"), user("alice","member",true));
    await setDoc(doc(db,"users","bob"), user("bob","member",true));
    await setDoc(doc(db,"users","gone"), user("gone","member",false));
    const base = { title:"기존", category:"work", startAt:null, endAt:null, startDate:"2026-12-10", endDate:"2026-12-12", allDay:true,
      location:"", memo:"", createdAt:T0, updatedAt:T0, isDeleted:false, deletedAt:null, deletedBy:null };
    await setDoc(doc(db,"events","a1"), { ...base, ownerId:"alice", updatedBy:"alice" });
    await setDoc(doc(db,"events","b1"), { ...base, ownerId:"bob", updatedBy:"bob" });
    await setDoc(doc(db,"events","del"), { ...base, ownerId:"alice", updatedBy:"alice", isDeleted:true, deletedAt:T0, deletedBy:"alice" });
    await setDoc(doc(db,"eventLogs","l1"), { eventId:"a1", action:"create", title:"기존", by:"alice", at:T0 });
    await setDoc(doc(db,"settings","app"), { organizationName:"테스트", timezone:"Asia/Seoul", eventCategories:[], retentionPolicy:"" });
  });
}
const as = uid => env.authenticatedContext(uid, { email:`${uid}@test.com` }).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const liveQ = db => query(collection(db,"events"), where("isDeleted","==",false), where("endDate",">=","2026-12-01"), orderBy("endDate"));

await seed();

console.log("\n[1] 로그인하지 않은 사용자");
await t("일정 조회 차단", ()=> assertFails(getDocs(liveQ(anon()))));
await t("직원 목록 조회 차단", ()=> assertFails(getDocs(collection(anon(),"users"))));
await t("일정 등록 차단", ()=> assertFails(setDoc(doc(anon(),"events","x"), ev("alice"))));

console.log("\n[2] 첫 로그인(승인 대기 문서 만들기)");
await t("본인 승인 대기 문서 생성 허용", ()=> assertSucceeds(setDoc(doc(as("newbie"),"users","newbie"),
  { displayName:"newbie", email:"newbie@test.com", color:"#2563EB", role:"member", active:false, createdAt:serverTimestamp(), updatedAt:serverTimestamp() })));
await t("스스로 active:true로 생성 차단", ()=> assertFails(setDoc(doc(as("hack1"),"users","hack1"),
  { displayName:"h", email:"hack1@test.com", color:"#2563EB", role:"member", active:true, createdAt:serverTimestamp(), updatedAt:serverTimestamp() })));
await t("스스로 관리자로 생성 차단", ()=> assertFails(setDoc(doc(as("hack2"),"users","hack2"),
  { displayName:"h", email:"hack2@test.com", color:"#2563EB", role:"admin", active:false, createdAt:serverTimestamp(), updatedAt:serverTimestamp() })));
await t("다른 사람 문서 생성 차단", ()=> assertFails(setDoc(doc(as("hack3"),"users","someone"),
  { displayName:"h", email:"hack3@test.com", color:"#2563EB", role:"member", active:false, createdAt:serverTimestamp(), updatedAt:serverTimestamp() })));
await t("이메일을 다르게 적어 생성 차단", ()=> assertFails(setDoc(doc(as("hack4"),"users","hack4"),
  { displayName:"h", email:"ceo@test.com", color:"#2563EB", role:"member", active:false, createdAt:serverTimestamp(), updatedAt:serverTimestamp() })));
await t("승인 대기 직원: 본인 문서 읽기 허용", ()=> assertSucceeds(getDoc(doc(as("newbie"),"users","newbie"))));
await t("승인 대기 직원: 일정 조회 차단", ()=> assertFails(getDocs(liveQ(as("newbie")))));
await t("승인 대기 직원: 다른 직원 정보 조회 차단", ()=> assertFails(getDoc(doc(as("newbie"),"users","alice"))));
await t("승인 대기 직원: 일정 등록 차단", ()=> assertFails(setDoc(doc(as("newbie"),"events","n1"), ev("newbie"))));

console.log("\n[3] 비활성화된 직원 (로그인 세션이 남아 있어도)");
await t("일정 조회 차단", ()=> assertFails(getDocs(liveQ(as("gone")))));
await t("일정 등록 차단", ()=> assertFails(setDoc(doc(as("gone"),"events","g1"), ev("gone"))));
await t("직원 목록 조회 차단", ()=> assertFails(getDocs(collection(as("gone"),"users"))));

console.log("\n[4] 일반 직원 — 조회·등록");
await t("현재 일정 조회 허용", ()=> assertSucceeds(getDocs(liveQ(as("alice")))));
await t("직원 목록 조회 허용", ()=> assertSucceeds(getDocs(collection(as("alice"),"users"))));
await t("삭제된 일정 직접 읽기 차단", ()=> assertFails(getDoc(doc(as("alice"),"events","del"))));
await t("삭제 포함 전체 조회 차단", ()=> assertFails(getDocs(collection(as("alice"),"events"))));
await t("본인 일정 등록 허용", ()=> assertSucceeds(setDoc(doc(as("alice"),"events","n1"), ev("alice"))));
await t("종일 일정 등록 허용", ()=> assertSucceeds(setDoc(doc(as("alice"),"events","n2"), ev("alice",{ allDay:true, startAt:null, endAt:null, endDate:"2026-12-18" }))));
await t("다른 사람 이름(ownerId)으로 등록 차단", ()=> assertFails(setDoc(doc(as("alice"),"events","n3"), ev("bob",{ updatedBy:"alice" }))));
await t("허용되지 않은 유형 차단", ()=> assertFails(setDoc(doc(as("alice"),"events","n4"), ev("alice",{ category:"party" }))));
await t("종료일이 시작일보다 빠르면 차단", ()=> assertFails(setDoc(doc(as("alice"),"events","n5"), ev("alice",{ endDate:"2026-12-15" }))));
await t("종료 시간이 시작 시간보다 빠르면 차단", ()=> assertFails(setDoc(doc(as("alice"),"events","n6"),
  ev("alice",{ endAt: Timestamp.fromDate(new Date("2026-12-15T23:00:00Z")) }))));
await t("제목 101자 차단", ()=> assertFails(setDoc(doc(as("alice"),"events","n7"), ev("alice",{ title:"가".repeat(101) }))));
await t("빈 제목 차단", ()=> assertFails(setDoc(doc(as("alice"),"events","n8"), ev("alice",{ title:"" }))));
await t("허용되지 않은 필드 추가 차단", ()=> assertFails(setDoc(doc(as("alice"),"events","n9"), ev("alice",{ hack:true }))));
await t("날짜 형식 오류 차단", ()=> assertFails(setDoc(doc(as("alice"),"events","n10"), ev("alice",{ startDate:"2026/12/16" }))));
await t("종일 일정에 시간 값 섞기 차단", ()=> assertFails(setDoc(doc(as("alice"),"events","n11"), ev("alice",{ allDay:true }))));
await t("처음부터 삭제 상태로 등록 차단", ()=> assertFails(setDoc(doc(as("alice"),"events","n12"), ev("alice",{ isDeleted:true }))));
await t("등록일시 조작 차단", ()=> assertFails(setDoc(doc(as("alice"),"events","n13"), ev("alice",{ createdAt:T0 }))));
await t("메모 1001자 차단", ()=> assertFails(setDoc(doc(as("alice"),"events","n14"), ev("alice",{ memo:"a".repeat(1001) }))));

console.log("\n[5] 일반 직원 — 수정·삭제");
const upd = (uid, extra={}) => ({ title:"수정됨", updatedAt:serverTimestamp(), updatedBy:uid, ...extra });
await t("본인 일정 수정 허용", ()=> assertSucceeds(updateDoc(doc(as("alice"),"events","a1"), upd("alice"))));
await t("다른 직원 일정 수정 차단", ()=> assertFails(updateDoc(doc(as("alice"),"events","b1"), upd("alice"))));
await t("작성자(ownerId) 변경 차단", ()=> assertFails(updateDoc(doc(as("alice"),"events","a1"), upd("alice",{ ownerId:"bob" }))));
await t("등록일시 변경 차단", ()=> assertFails(updateDoc(doc(as("alice"),"events","a1"), upd("alice",{ createdAt:serverTimestamp() }))));
await t("수정자 위조 차단", ()=> assertFails(updateDoc(doc(as("alice"),"events","a1"), upd("bob"))));
await t("다른 직원 일정 삭제(Soft) 차단", ()=> assertFails(updateDoc(doc(as("alice"),"events","b1"),
  upd("alice",{ isDeleted:true, deletedAt:serverTimestamp(), deletedBy:"alice" }))));
await t("삭제자 기록 없이 삭제 차단", ()=> assertFails(updateDoc(doc(as("alice"),"events","a1"), upd("alice",{ isDeleted:true }))));
await t("본인 일정 Soft Delete 허용", ()=> assertSucceeds(updateDoc(doc(as("alice"),"events","a1"),
  upd("alice",{ isDeleted:true, deletedAt:serverTimestamp(), deletedBy:"alice" }))));
await t("일반 직원 복구 차단", ()=> assertFails(updateDoc(doc(as("alice"),"events","del"),
  upd("alice",{ isDeleted:false, deletedAt:null, deletedBy:null }))));
await t("일반 직원 영구 삭제 차단", ()=> assertFails(deleteDoc(doc(as("alice"),"events","n1"))));

console.log("\n[6] 권한 필드 보호");
await t("본인 권한을 관리자로 변경 차단", ()=> assertFails(updateDoc(doc(as("alice"),"users","alice"), { role:"admin", updatedAt:serverTimestamp() })));
await t("본인 이름 변경도 관리자만", ()=> assertFails(updateDoc(doc(as("alice"),"users","alice"), { displayName:"x", updatedAt:serverTimestamp() })));
await t("다른 직원 활성화 변경 차단", ()=> assertFails(updateDoc(doc(as("alice"),"users","gone"), { active:true, updatedAt:serverTimestamp() })));
await t("직원 문서 삭제 차단", ()=> assertFails(deleteDoc(doc(as("alice"),"users","bob"))));

console.log("\n[7] 관리자");
await t("다른 직원 일정 수정 허용", ()=> assertSucceeds(updateDoc(doc(as("admin"),"events","b1"), upd("admin"))));
await t("관리자도 작성자 변경은 차단", ()=> assertFails(updateDoc(doc(as("admin"),"events","b1"), upd("admin",{ ownerId:"admin" }))));
await t("삭제된 일정 조회 허용", ()=> assertSucceeds(getDocs(query(collection(as("admin"),"events"), where("isDeleted","==",true), orderBy("deletedAt","desc")))));
await t("전체 일정(백업) 조회 허용", ()=> assertSucceeds(getDocs(collection(as("admin"),"events"))));
await t("삭제 일정 복구 허용", ()=> assertSucceeds(updateDoc(doc(as("admin"),"events","del"), upd("admin",{ isDeleted:false, deletedAt:null, deletedBy:null }))));
await t("휴지통에 없는 일정 영구 삭제 차단", ()=> assertFails(deleteDoc(doc(as("admin"),"events","b1"))));
await t("휴지통 일정 영구 삭제 허용", ()=> assertSucceeds(deleteDoc(doc(as("admin"),"events","a1"))));
await t("직원 승인(활성화) 허용", ()=> assertSucceeds(updateDoc(doc(as("admin"),"users","newbie"), { active:true, color:"#0D9488", updatedAt:serverTimestamp() })));
await t("직원 이메일 변경 차단", ()=> assertFails(updateDoc(doc(as("admin"),"users","bob"), { email:"x@test.com", updatedAt:serverTimestamp() })));
await t("잘못된 색상 값 차단", ()=> assertFails(updateDoc(doc(as("admin"),"users","bob"), { color:"red", updatedAt:serverTimestamp() })));
await t("관리자 자기 자신 비활성화 차단", ()=> assertFails(updateDoc(doc(as("admin"),"users","admin"), { active:false, updatedAt:serverTimestamp() })));
await t("직원 비활성화 허용", ()=> assertSucceeds(updateDoc(doc(as("admin"),"users","bob"), { active:false, updatedAt:serverTimestamp() })));
await t("→ 비활성화 즉시 bob 일정 조회 차단", ()=> assertFails(getDocs(liveQ(as("bob")))));

console.log("\n[8] 변경 기록");
await t("일정 저장과 기록을 함께(배치) 허용", async ()=>{
  const db = as("alice"); const b = writeBatch(db);
  b.set(doc(db,"events","n20"), ev("alice"));
  b.set(doc(db,"eventLogs","l20"), { eventId:"n20", action:"create", title:"회의", by:"alice", at:serverTimestamp() });
  await assertSucceeds(b.commit());
});
await t("다른 사람 이름으로 기록 차단", ()=> assertFails(setDoc(doc(as("alice"),"eventLogs","l21"),
  { eventId:"x", action:"create", title:"t", by:"admin", at:serverTimestamp() })));
await t("일반 직원 기록 조회 차단", ()=> assertFails(getDocs(collection(as("alice"),"eventLogs"))));
await t("관리자 기록 조회 허용", ()=> assertSucceeds(getDocs(query(collection(as("admin"),"eventLogs"), orderBy("at","desc")))));
await t("기록 수정 차단(관리자 포함)", ()=> assertFails(updateDoc(doc(as("admin"),"eventLogs","l1"), { title:"x" })));
await t("기록 삭제 차단(관리자 포함)", ()=> assertFails(deleteDoc(doc(as("admin"),"eventLogs","l1"))));

console.log("\n[9] 설정·기타 경로");
await t("직원 설정 읽기 허용", ()=> assertSucceeds(getDoc(doc(as("alice"),"settings","app"))));
await t("직원 설정 변경 차단", ()=> assertFails(setDoc(doc(as("alice"),"settings","app"), { organizationName:"x", timezone:"Asia/Seoul", eventCategories:[], retentionPolicy:"" })));
await t("관리자 설정 변경 허용", ()=> assertSucceeds(setDoc(doc(as("admin"),"settings","app"), { organizationName:"우리 팀", timezone:"Asia/Seoul", eventCategories:[], retentionPolicy:"30일", updatedAt:serverTimestamp() })));
await t("정의되지 않은 컬렉션 접근 차단", ()=> assertFails(getDocs(collection(as("admin"),"secrets"))));
await t("정의되지 않은 컬렉션 쓰기 차단", ()=> assertFails(setDoc(doc(as("admin"),"secrets","x"), { a:1 })));

console.log(`\n결과: 통과 ${pass} / 실패 ${fail}`);
await env.cleanup();
process.exit(fail ? 1 : 0);
