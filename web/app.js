'use strict';
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const CONFIG=window.BOARD_CONFIG||{};let sessionToken=readAuthorizationCookie()||sessionStorage.getItem('board-session')||'';
let state=null,editing=false,view='board',collapsed=new Set(JSON.parse(localStorage.getItem('board-collapsed')||'[]')),selection=new Set(),anchor=null,dragTask=null,dialogSave=null,refreshing=false,manageRepo='',toastTimer;
let fourGroupView=localStorage.getItem('board-group-view')==='four';
const expandedProjectGroups=new Set();
const colors=['#8f9d87','#c88b77','#bcad6c','#839bb4','#749b75','#839bb4','#a293c7'];
const actions={'repo.save':'更新项目','task.pin':'调整事项置顶','task.save':'保存事项','task.move':'移动 / 排序事项','task.archive':'归档事项','note.save':'更新栏目说明','user.save':'更新用户','account.save':'更新公有账号','account.archive':'归档公有账号','grant.set':'调整账号授权','token.update':'修改链接权限','token.create':'签发访问链接','token.revoke':'撤销访问链接'};
function toast(message){$('#toast').textContent=message;$('#toast').classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').classList.remove('show'),3500)}
async function api(path,data){const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),30000);try{const res=await fetch((CONFIG.apiBase||'')+'/api/'+path+(!data?(path.includes('?')?'&':'?')+'_='+Date.now():''),{signal:controller.signal,method:data?'POST':'GET',headers:{...(data?{'Content-Type':'application/json'}:{}),...(sessionToken?{Authorization:'Bearer '+sessionToken}:{})},body:data?JSON.stringify(data):undefined,cache:'no-store'});const result=await res.json();if(!res.ok){if(res.status===403){editing=false;await refresh()}throw Object.assign(new Error(result.error||'操作失败'),{status:res.status,code:result.code,conflict:result.conflict})}return result}catch(e){if(e.name==='AbortError')e=new Error('连接超时，正在核对本次操作结果。');if(path.startsWith('state')&&CONFIG.static&&!sessionToken){const fallback=await fetch('./public-state.json',{cache:'no-store'});if(fallback.ok){const snapshot=await fallback.json();return {...snapshot,tasks:snapshot.tasks.filter(t=>t.column===4),views:['accepted'],offlineSnapshot:true}}}throw e}finally{clearTimeout(timer)}}
let mutationTail=Promise.resolve(),pendingMutations=0;
function change(data){if(data.action==='note.save'&&data.baseNote===undefined)data={...data,baseNote:dirtyNotes.get(data.repoId+':'+data.column)??(state.repos.find(r=>r.id===data.repoId)?.notes||state.notes)[data.column]??''};return runMutation('change',data)}
async function refresh(){return refreshState()}
function renderPoints(){
 const box=$('#points-panel'),p=state.points;box.hidden=!p||view==='accepted';if(!p)return;
 box.innerHTML='<div class="points-summary"><strong>我的积分 '+esc(p.balance)+'</strong> <button id="points-daily">领取每日 '+p.rules.daily+' 积分</button> <button id="points-open">积分中心 · 规则与审批</button> <span>单一积分 · 免费累计上限 '+p.rules.freeCap+' · 北京时间结算</span></div>';
 $('#points-daily').onclick=async()=>{try{await change({action:'points.daily'});toast('每日额度已结算')}catch(e){toast(e.message)}};$('#points-open').onclick=pointCenter;
}
function render(){
 renderPoints();
 document.body.dataset.editing=String(editing&&state.actor.edit);
 $('#actor').textContent=state.actor.name;$('#authorize').hidden=state.actor.id!=='anonymous';$('#permission-summary').textContent=permissionSummary(state);$('#permission-summary').title=permissionSummary(state);$('#logout').hidden=state.actor.id==='anonymous';$('#mode').disabled=false;$('#mode').setAttribute('aria-disabled',String(!state.actor.edit));$('#mode').textContent=editing?'✎ 编辑模式':'◉ 只读模式';$('#mode').classList.toggle('editing',editing);
 $('#mode-hint').textContent=editing?'按住整张卡片拖入目标栏目或行间；也可拖动项目':'当前只读；使用有效会话或编辑链接后可拖拽';
 $('#add-task').hidden=!editing;$('#add-project').hidden=!state.actor.supervisor||!editing;
 $('#supervisor-link').hidden=!state.actor.supervisor||!state.actor.signedIn;
 const allowedViews=state.views||(['board','accepted']);for(const tab of $$('.tab'))tab.hidden=!allowedViews.includes(tab.dataset.view);if(!allowedViews.includes(view))view='accepted';
 const canAccounts=!!state.actor.canAccounts;$('.tab[data-view="accounts"]').hidden=!canAccounts;if(view==='accounts'&&!canAccounts)view='board';const manage=state.actor.manage;$('.tab[data-view="manage"]').hidden=!manage; if(view==='manage'&&!manage)view='board';
 for(const tab of $$('.tab'))tab.classList.toggle('active',tab.dataset.view===view);
 for(const v of $$('.view'))v.hidden=v.id!==(view==='accepted'?'board':view)+'-view';
 $('#history').hidden=!allowedViews.includes('board');$('#add-project').hidden=view==='accepted'||!state.actor.supervisor||!editing;
 const done=state.tasks.filter(t=>t.column===4).length;
 $('#stats').innerHTML='<div class="stat"><strong>'+state.tasks.length+'</strong><span>全部事项</span></div><div class="stat"><strong>'+state.tasks.filter(t=>t.column!==4).length+'</strong><span>进行中</span></div><div class="stat"><strong>'+done+'</strong><span>已验收</span></div>';
 const filter=$('#project-filter').value;$('#project-filter').innerHTML='<option value="">全部项目</option>'+state.repos.filter(isBoardProject).map(r=>'<option value="'+esc(r.id)+'">'+esc(r.name)+'</option>').join('');if(state.repos.some(r=>r.id===filter&&isBoardProject(r)))$('#project-filter').value=filter;
 if(view==='board'||view==='accepted')renderBoard();if(canAccounts){if(view==='accounts')renderAccounts();}else $('#accounts').replaceChildren();if(manage){if(view==='manage')renderManage();}else {for(const selector of ['#pool','#users','#tokens'])$(selector).replaceChildren();}renderMemberAccess();renderPointCenter();if(view==='prompts')renderPromptPicker();
}
function renderPromptPicker(){
 const column=$('#prompt-column'),tasks=$('#prompt-task');
 const selectedColumn=column.value,selectedTask=tasks.value;
 column.innerHTML='<option value="">选择栏目</option>'+state.columns.map((name,index)=>'<option value="'+index+'">'+esc(name)+'</option>').join('');
 column.value=selectedColumn;
 const editableRepos=new Set(state.repos.filter(r=>r.canEdit&&isBoardProject(r)).map(r=>r.id));
 const editableTasks=state.tasks.filter(t=>editableRepos.has(t.repoId));
 const items=selectedColumn===''?[]:editableTasks.filter(t=>t.column===Number(selectedColumn));
 items.sort((a,b)=>a.columnNumber-b.columnNumber);
 tasks.innerHTML='<option value="">选择编号</option>'+items.map(t=>'<option value="'+esc(t.id)+'">'+esc(t.columnNumber)+'. '+esc(t.title)+'</option>').join('');
 tasks.value=items.some(t=>t.id===selectedTask)?selectedTask:'';
 tasks.disabled=selectedColumn==='';
 $('#open-prompts').disabled=!tasks.value;
 const saved=editableTasks.filter(t=>state.savedPromptCounts?.[t.id])
  .sort((a,b)=>a.column-b.column||a.columnNumber-b.columnNumber);
 patchHTML($('#saved-prompt-items'),saved.map(t=>'<li><button type="button" data-saved-prompt-task="'+esc(t.id)+'"><strong>'+esc(state.columns[t.column])+' '+esc(t.columnNumber)+'. '+esc(t.title)+'</strong><span>'+state.savedPromptCounts[t.id]+' 段</span></button>'+'</li>').join(''));
}
$('#saved-prompt-items').onclick=event=>{
 const item=event.target.closest('[data-saved-prompt-task]');
 if(item)jumpToTaskPrompts(item.dataset.savedPromptTask);
};
$('#prompt-column').onchange=()=>{$('#prompt-task').value='';renderPromptPicker()};
$('#prompt-task').onchange=()=>{$('#open-prompts').disabled=!$('#prompt-task').value};
$('#open-prompts').onclick=()=>openTaskPrompts(state.tasks.find(t=>t.id===$('#prompt-task').value));
function jumpToTaskPrompts(id){
 const task=state.tasks.find(t=>t.id===id);
 if(!task)return toast('事项已不存在');
 if(!state.views?.includes('prompts')||!state.repos.some(r=>r.id===task.repoId&&r.canEdit))return toast('需要该项目的编辑权限');
 view='prompts';
 render();
 $('#prompt-column').value=String(task.column);
 renderPromptPicker();
 $('#prompt-task').value=task.id;
 $('#open-prompts').disabled=!$('#prompt-task').value;
 openTaskPrompts(task);
}
async function openTaskPrompts(task){
 if(!task)return;
 const title=state.columns[task.column]+' '+task.columnNumber+'. '+task.title;
 let revision=null;
 openDialog(title,[{type:'html',value:'<div id="prompt-fields"></div><button type="button" id="add-prompt" aria-label="添加一段提示词">＋</button>'}],form=>{
  if(revision===null)throw new Error('尚未取得此事项的已保存提示词');
  const titles=form.getAll('promptTitle');
  const entries=form.getAll('prompt').map((body,index)=>({body,title:titles[index].trim()}))
   .filter(entry=>entry.body.trim()||entry.title);
  return change({action:'prompt.save',id:task.id,prompts:entries.map(entry=>entry.body),promptTitles:entries.map(entry=>entry.title),promptRevision:revision});
 });
 const scope=currentFormScope;
 const fields=$('#prompt-fields'),add=$('#add-prompt'),save=$('#save');
 save.disabled=true;
 const renumber=()=>{
  [...fields.children].forEach((row,index)=>{
   const heading=row.querySelector('[name="promptTitle"]'),number=index+1;
   heading.placeholder='提示词 '+number;
   heading.setAttribute('aria-label','第 '+number+' 段提示词的标题');
   row.querySelector('textarea').setAttribute('aria-label','第 '+number+' 段提示词的正文');
  });
  add.disabled=fields.children.length>=30;
 };
 const insert=(value='',heading='',before=null)=>{
  const row=document.createElement('div');
  row.className='field prompt-row';
  const titleInput=document.createElement('input');
  titleInput.type='text';
  titleInput.name='promptTitle';
  titleInput.maxLength=180;
  titleInput.value=heading;
  const input=document.createElement('textarea');
  input.name='prompt';
  input.rows=1;
  input.maxLength=20000;
  input.value=value;
  const copy=document.createElement('button');
  copy.type='button';
  copy.className='copy-prompt';
  copy.textContent='复制';
  copy.onclick=async()=>{
   try{await navigator.clipboard.writeText(input.value);toast('提示词已复制')}
   catch{input.focus();input.select();toast('请按 Ctrl+C 复制已选中的完整提示词')}
  };
  row.append(titleInput,input,copy);
  fields.insertBefore(row,before);
  return input;
 };
 const first=insert();
 renumber();
 add.onclick=()=>{const input=insert();renumber();input.focus()};
 first.focus();
 try{
  const saved=state.savedPrompts?.[task.id]||await api('prompts?id='+encodeURIComponent(task.id));
  if(currentFormScope!==scope||!$('#dialog').open)return;
  if(saved.prompts.length){
   const initial=first.parentElement;
   const firstTitle=initial.querySelector('[name="promptTitle"]');
   const empty=!first.value&&!firstTitle.value&&fields.children.length===1;
   if(empty){
    first.value=saved.prompts[0];
    firstTitle.value=saved.titles?.[0]||'';
   }
   const before=empty?initial.nextSibling:initial;
   for(let index=empty?1:0;index<saved.prompts.length;index++){
    insert(saved.prompts[index],saved.titles?.[index]||'',before);
   }
   renumber();
  }
  revision=saved.revision;
  save.disabled=false;
 }catch(error){if(currentFormScope===scope&&$('#dialog').open)$('#form-error').textContent=error.message}
}
function renderMemberAccess(){
 const supervisor=state.actor.supervisor,links=state.memberLinks||[],members=state.organizationMembers||[];
 $('#member-access').hidden=supervisor?view!=='manage':!state.actor.organizationMember&&!links.length;
 $('#member-link').hidden=!state.actor.canIssueMemberLinks;$('#add-member-policy').hidden=!supervisor;
 $('#organization-members').innerHTML=supervisor?members.map(m=>'<article class="token-card"><strong>'+esc(m.githubLogin)+'</strong><p>成员权限：'+(m.accessEnabled===false?'已停用':'启用')+' · 签发权限：'+(m.canIssueLinks===false?'已关闭':'启用')+' · '+(m.verified?'已验证组织成员':'待本人 GitHub 登录验证')+'</p><div class="section-actions"><button data-member-access="'+esc(m.githubId)+'">'+(m.accessEnabled===false?'恢复成员权限':'停用成员权限')+'</button><button data-member-issue="'+esc(m.githubId)+'">'+(m.canIssueLinks===false?'开启签发权限':'关闭签发权限并撤销旧链接')+'</button>'+(m.verified&&m.accessEnabled!==false&&m.canIssueLinks!==false?'<button data-member-create="'+esc(m.githubId)+'">签发成员永久链接</button>':'')+'</div></article>').join(''):'';
 $('#member-links').innerHTML=links.length?links.map(t=>'<article class="token-card"><strong>'+esc(t.label)+'</strong><p>永久有效 · 成员 '+esc(t.memberId)+' · '+(t.revokedAt?'已撤销':t.active===false?'权限已失效':'有效')+'</p>'+(!t.revokedAt?'<button data-member-revoke="'+esc(t.id)+'">撤销此链接</button>':'')+'</article>').join(''):'<p class="panel-hint">尚无成员永久链接。</p>';
 for(const b of $$('[data-member-access]'))b.onclick=async()=>{const m=members.find(x=>String(x.githubId)===b.dataset.memberAccess);if(m.accessEnabled!==false&&!confirm('停用该成员，并撤销其全部成员链接？恢复成员权限不会恢复旧链接。'))return;try{await change({action:'member.update',memberId:m.githubId,base:{accessEnabled:m.accessEnabled,canIssueLinks:m.canIssueLinks},accessEnabled:m.accessEnabled===false})}catch(e){toast(e.message)}};
 for(const b of $$('[data-member-issue]'))b.onclick=async()=>{const m=members.find(x=>String(x.githubId)===b.dataset.memberIssue);try{await change({action:'member.update',memberId:m.githubId,base:{accessEnabled:m.accessEnabled,canIssueLinks:m.canIssueLinks},canIssueLinks:m.canIssueLinks===false})}catch(e){toast(e.message)}};
 for(const b of $$('[data-member-create]'))b.onclick=()=>generateMemberLink(b.dataset.memberCreate);
 for(const b of $$('[data-member-revoke]'))b.onclick=async()=>{if(!confirm('撤销此成员链接及从它签发的后续链接？'))return;try{await change({action:'member.link.revoke',id:b.dataset.memberRevoke})}catch(e){toast(e.message)}};
 $('#member-link').onclick=()=>generateMemberLink();
 $('#add-member-policy').onclick=()=>openDialog('设置组织成员权限',[field('login','GitHub 用户名','text','',{required:true,max:39}),{type:'html',value:'<label><input name="accessEnabled" type="checkbox" checked>启用成员权限</label><label><input name="canIssueLinks" type="checkbox" checked>允许签发成员永久链接</label>'}],f=>change({action:'member.update',login:f.get('login'),accessEnabled:!!f.get('accessEnabled'),canIssueLinks:!!f.get('canIssueLinks')}));
}
async function generateMemberLink(memberId){try{const r=await change({action:'member.link.create',...(memberId?{memberId}:{})});const link=new URL(CONFIG.frontendUrl||location.href);link.hash='session='+r.token;openDialog('成员永久链接',[field('link','打开即获得对应成员权限','text',link.href,{readonly:true,help:'不设到期时间；主管可停用成员、关闭签发或撤销链接。'}),{type:'html',value:'<button type="button" id="copy-member-link">复制成员永久链接</button>'}],null);$('#copy-member-link').onclick=()=>copyText(link.href)}catch(e){toast(e.message)}}
function orderedRepos(){return [...state.repos].sort((a,b)=>(a.rank??-Date.parse(a.createdAt))-(b.rank??-Date.parse(b.createdAt))||a.id.localeCompare(b.id))}
function isBoardProject(repo){return repo.name!=='交互验收临时项目 2026-11-18T04:05:40.749Z'}
function renderColumnProjects(repos,col,q){
 const groups=repos.map(r=>{const showHeading=fourGroupView||r.name!=='team-noticeboard';const folded=fourGroupView?!expandedProjectGroups.has(col+':'+r.id):(showHeading&&collapsed.has(r.id))||(col===4&&((showHeading&&collapsed.has('done:'+r.id))||collapsed.has('done:all'))),can=editing&&r.canEdit;const list=state.tasks.filter(t=>t.repoId===r.id&&t.column===col&&[t.title,t.body,t.proposer,t.assignee,t.host,t.finisher].join(' ').toLowerCase().includes(q)).sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||a.rank-b.rank||b.createdAt.localeCompare(a.createdAt)||a.id.localeCompare(b.id));return '<section class="project-shell" data-repo-id="'+r.id+'" data-drag-source><div class="project-heading"'+(showHeading||can?'':' hidden')+'>'+(can?'<button class="drag-handle" data-drag-kind="repo" data-id="'+r.id+'" aria-label="拖动项目 '+esc(r.name)+'">⠿</button>':'')+'<button class="project-toggle"'+(showHeading?'':' hidden')+' data-project="'+r.id+'" data-project-column="'+col+'" aria-expanded="'+!folded+'">'+(folded?'▸ ':'▾ ')+esc(r.name)+' <span>'+list.length+'</span></button></div><div class="column-body" data-repo-id="'+r.id+'" data-column="'+col+'">'+(folded?'<p class="empty-column">已折叠 '+list.length+' 条事项</p>':list.map(t=>taskCard(t,r)).join('')||(can?'':'<p class="empty-column">暂无事项</p>'))+'</div></section>'}).join('');
 return groups+(fourGroupView?Array.from({length:Math.max(0,4-repos.length)},()=>'<section class="project-group-placeholder" aria-label="空分组"><p class="empty-column">暂无分组</p></section>').join(''):'');
}
function renderBoard(){
 const q=$('#search').value.trim().toLowerCase(),filter=$('#project-filter').value;const repos=orderedRepos().filter(r=>isBoardProject(r)&&(!filter||r.id===filter));
 const visibleRepoIds=new Set(repos.map(r=>r.id));
 $('#board').classList.toggle('accepted-board',view==='accepted');
 $('#board').classList.toggle('four-group-view',fourGroupView);
 const acceptedFolded=fourGroupView?!repos.some(r=>expandedProjectGroups.has('4:'+r.id)):collapsed.has('done:all');
 const viewButton=$('#toggle-group-view');viewButton.textContent=fourGroupView?'每栏四组':'普通视图';viewButton.setAttribute('aria-pressed',String(fourGroupView));viewButton.title=fourGroupView?'切换为普通视图':'切换为每栏四组';
 patchBoard((view==='accepted'?[4]:[0,1,2,5,3,6]).map(col=>{const name=state.columns[col]+(state.points&&[0,1,2,5].includes(col)?' · 权重 '+state.points.rules.weights[col]:'');const total=state.tasks.filter(t=>visibleRepoIds.has(t.repoId)&&t.column===col).length;return '<section class="column" data-column="'+col+'" style="--col:'+colors[col]+'"><div class="column-head"><span class="dot"></span>'+(col===4?'<button class="accepted-toggle" data-accepted="all" aria-expanded="'+!acceptedFolded+'">'+(acceptedFolded?'▸ ':'▾ ')+esc(name)+'</button>':esc(name))+'<span class="count">'+total+'</span></div><div class="column-notes">'+(repos.length?repos.map(r=>{const can=editing&&r.canEdit;return '<label class="column-note"><textarea data-note-repo="'+r.id+'" data-note-column="'+col+'" rows="2" '+(can?'':'readonly')+' aria-label="'+esc(r.name)+' '+esc(name)+' 栏目说明">'+esc((r.notes||state.notes)[col]||'')+'</textarea>'+(can?'<button data-save-note="'+r.id+':'+col+'">保存说明</button>':'')+'</label>'}).join(''):'<label class="column-note"><textarea readonly rows="2" aria-label="栏目说明">'+esc(state.notes[col]||'')+'</textarea></label>')+'</div><div class="column-projects">'+renderColumnProjects(repos,col,q)+(repos.length||fourGroupView?'':'<p class="empty-column">暂无事项</p>')+'</div></section>'}).join(''));
 for(const b of $$('.project-toggle'))b.onclick=()=>{if(fourGroupView){const key=b.dataset.projectColumn+':'+b.dataset.project;expandedProjectGroups.has(key)?expandedProjectGroups.delete(key):expandedProjectGroups.add(key);}else{collapsed.has(b.dataset.project)?collapsed.delete(b.dataset.project):collapsed.add(b.dataset.project);localStorage.setItem('board-collapsed',JSON.stringify([...collapsed]));}renderBoard()};
 for(const b of $$('[data-accepted]'))b.onclick=()=>{if(fourGroupView){for(const r of repos){const key='4:'+r.id;acceptedFolded?expandedProjectGroups.add(key):expandedProjectGroups.delete(key);}}else{const key='done:'+b.dataset.accepted;collapsed.has(key)?collapsed.delete(key):collapsed.add(key);localStorage.setItem('board-collapsed',JSON.stringify([...collapsed]));}renderBoard()};
 for(const b of $$('[data-pin-task]'))b.onclick=async e=>{e.preventDefault();e.stopPropagation();b.disabled=true;try{const task=state.tasks.find(t=>t.id===b.dataset.pinTask);await change({action:'task.pin',id:task.id,pinned:!task.pinned})}catch(error){toast(error.message)}finally{b.disabled=false}};
 for(const b of $$('[data-claim-task]'))b.onclick=async()=>{try{await change({action:'task.claim',id:b.dataset.claimTask})}catch(e){toast(e.message)}};
 for(const b of $$('[data-settle-task]'))b.onclick=()=>pointSettleForm(state.tasks.find(t=>t.id===b.dataset.settleTask));
 for(const d of $$('[data-task-details]'))d.ontoggle=()=>{if(d.open)expandedTasks.add(d.dataset.taskDetails);else expandedTasks.delete(d.dataset.taskDetails)};
 for(const b of $$('#board [data-task-prompts]'))b.onclick=()=>jumpToTaskPrompts(b.dataset.taskPrompts);
 for(const b of $$('[data-edit-task]'))b.onclick=()=>editTask(state.tasks.find(t=>t.id===b.dataset.editTask));for(const b of $$('[data-view-task]'))b.onclick=()=>editTask(state.tasks.find(t=>t.id===b.dataset.viewTask),true);
 for(const b of $$('[data-archive-task]'))b.onclick=async()=>{if(confirm('删除这条事项？历史记录保留。'))try{await change({action:'task.archive',id:b.dataset.archiveTask});toast('已归档并保留历史')}catch(e){toast(e.message)}};
 for(const b of $$('[data-save-note]'))b.onclick=async()=>{const [repoId,col]=b.dataset.saveNote.split(':');const input=$('[data-note-repo="'+repoId+'"][data-note-column="'+col+'"]');try{await change({action:'note.save',repoId,column:+col,note:input.value});toast('栏目说明已保存')}catch(e){toast(e.message)}};
}
$('#toggle-group-view').onclick=()=>{fourGroupView=!fourGroupView;localStorage.setItem('board-group-view',fourGroupView?'four':'normal');renderBoard()};
const expandedTasks=new Set();
function taskCard(t,r){
 const can=editing&&r.canEdit;
 const legacy=/^\s*(\d{1,9})[.．、]\s*/.exec(t.title||'');const name=legacy&&Number(legacy[1])===t.historyNumber?t.title.slice(legacy[0].length):t.title;
 const numbering=(t.columnNumber?'<span class="task-column-number" title="当前栏编号，越小越重要">'+esc(t.columnNumber)+'. </span>':'')+'<span class="task-name">'+esc(name)+'</span>'+(t.historyNumber?'<span class="task-history-number" title="历史编号，固定保留">历史 '+esc(t.historyNumber)+'</span>':'');
 const links=(t.personalRepositoryUrl?'<a class="repo-link" href="'+esc(t.personalRepositoryUrl)+'" target="_blank" rel="noopener noreferrer">个人仓库：'+esc(t.personalRepositoryUrl)+'</a>':'')+(t.repositoryUrl?'<a class="repo-link" href="'+esc(t.repositoryUrl)+'" target="_blank" rel="noopener noreferrer">仓库：'+esc(t.repositoryUrl)+'</a>':'');
 const meta=(t.pointQuote?'<span>置顶/调位 '+esc(t.pointQuote.pin)+' 积分</span>':'')+(t.pointRewarded?'<span>积分奖励已结算</span>':'')+(t.pointClaimant?'<span>已绑定积分认领</span>':'')+(t.proposer?'<span>提出：'+esc(personLabel(t.proposer))+'</span>':'')+(t.assignee?'<span>认领：'+esc(personLabel(t.assignee))+'</span>':'')+(t.host?'<span>BUG 所在主机：'+esc(t.host)+'</span>':'')+(t.finisher?'<span>完成：'+esc(t.finisher)+'</span>':'');
 return '<article class="task'+(t.pendingSave?' pending-save':'')+(t.pinned?' pinned':'')+'" data-id="'+t.id+'" data-repo-id="'+r.id+'" data-drag-source><details class="task-details" data-task-details="'+t.id+'"'+(expandedTasks.has(t.id)?' open':'')+'><summary><h3 title="'+esc(t.title)+'">'+numbering+'<button type="button" class="task-pin" data-pin-task="'+t.id+'" aria-label="'+(t.pinned?'取消置顶':'置顶')+'" aria-pressed="'+!!t.pinned+'" '+(can?'':'disabled')+' title="'+(t.pinned?'取消置顶':'置顶')+'"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 2h4l-1 4 3 3v1H9v4L8 15l-1-5H4V9l3-3z"/></svg></button></h3><p class="task-overview">'+esc(t.body||'')+'</p></summary><div class="task-expanded"><p class="task-body">'+esc(t.body||'')+'</p>'+links+(meta?'<div class="task-meta">'+meta+'</div>':'')+'<div class="task-buttons">'+(can&&!t.pointClaimant&&t.column!==4?'<button data-claim-task="'+t.id+'">认领并绑定奖励</button>':'')+(editing&&r.canManage&&t.column===4&&t.pointClaimant&&!t.pointRewarded?'<button data-settle-task="'+t.id+'">验收奖励</button>':'')+(can?'<button class="drag-handle" data-drag-kind="task" data-id="'+t.id+'" aria-label="拖动事项 '+esc(t.title)+'">⠿ 拖动</button><button data-edit-task="'+t.id+'">编辑</button><button data-archive-task="'+t.id+'">删除</button>':'<button data-view-task="'+t.id+'">查看详情</button>')+(r.canEdit?'<button type="button" class="task-prompts-link" data-task-prompts="'+esc(t.id)+'">提示词 ↗</button>':'')+'</div></div></details></article>';
}
function renderAccounts(){const available=state.accounts.filter(a=>a.canCopy!==false),project=$('#account-project'),previous=project.value,projects=state.repos.filter(r=>available.some(a=>a.repoId===r.id));project.innerHTML='<option value="">全部账号（含默认池）</option>'+projects.map(r=>'<option value="'+esc(r.id)+'">'+esc(r.name)+'</option>').join('');if(projects.some(r=>r.id===previous))project.value=previous;const q=$('#account-search').value.trim().toLowerCase(),list=available.filter(a=>(!project.value||a.repoId===project.value)&&[a.name,state.repos.find(r=>r.id===a.repoId)?.name].join(' ').toLowerCase().includes(q));$('#accounts-count').textContent='显示 '+list.length+' / '+available.length+' 个账号';$('#accounts').innerHTML=list.length?list.map(a=>'<article class="account-card"><div class="eyebrow">'+esc(state.repos.find(r=>r.id===a.repoId)?.name||'默认账号池')+'</div><h3>'+esc(a.name)+'</h3><p>已授权使用 · 账号链接仅在复制时获取</p><button class="copy-account" data-id="'+a.id+'">复制账号链接</button></article>').join(''):'<div class="empty-state"><h3>'+ (available.length?'没有匹配的账号':(state.actor.organizationMember?'默认账号池暂无账号':'暂无已分配账号'))+'</h3><p>'+(available.length?'调整项目或搜索条件。':(state.actor.organizationMember?'默认账号池中的可用账号会显示在这里。':'主管分配账号后会显示在这里。'))+'</p></div>';for(const b of $$('.copy-account'))b.onclick=()=>copyAccount(b.dataset.id);}
$('#account-project').onchange=renderAccounts;$('#account-search').oninput=renderAccounts;
async function copyAccount(id){toast('正在读取并复制账号链接…');try{const data=await api('copy',{id});await copyText(data.url)}catch(e){toast(e.message)}}
async function copyText(value){try{await navigator.clipboard.writeText(value);toast('链接已复制')}catch{openDialog('复制链接',[field('link','链接','text',value,{readonly:true})],null);$('#fields input').select()}}
$('#copy-public-entry').onclick=()=>copyText($('#public-entry-url').value);
function renderManage(){
 const repos=state.repos.filter(r=>r.canManage);if(!repos.some(r=>r.id===manageRepo))manageRepo=repos[0]?.id||'';
 $('#manage-repo').innerHTML=repos.map(r=>'<option value="'+r.id+'">'+esc(r.name)+'</option>').join('');$('#manage-repo').value=manageRepo;
 const accounts=state.accounts.filter(a=>!a.repoId||a.repoId===manageRepo),users=state.users.filter(u=>u.repoId===manageRepo);selection=new Set([...selection].filter(i=>accounts.some(a=>a.id===i)));
 $('#selection-count').textContent='已选 '+selection.size+' 个账号';
 $('#manage-context').textContent=accounts.length+' 个账号 · '+users.length+' 位用户';
 for(const key of ['grant-all','clear-all','delete-accounts','select-all','select-users','delete-users','add-user','add-account','edit-project','issue-token'])$('#'+key).hidden=false;
 $('#select-all').textContent=accounts.length&&selection.size===accounts.length?'取消全选':'全选账号';$('#select-users').textContent='全选用户';
 $('#pool').innerHTML=accounts.length?accounts.map(a=>'<div data-drag-source class="pool-item '+(selection.has(a.id)?'selected':'')+'" data-account="'+a.id+'" tabindex="0"><input type="checkbox" tabindex="-1" aria-label="选择 '+esc(a.name)+'" '+(selection.has(a.id)?'checked':'')+'><button class="drag-handle" data-drag-kind="account" data-id="'+a.id+'" aria-label="拖动账号 '+esc(a.name)+'">⠿</button><div class="pool-description">'+esc(a.name)+'<small>已分配 '+a.grants.length+' 人</small></div><button class="tiny" data-edit-account="'+a.id+'">编辑</button></div>').join(''):'<div class="empty-state">先添加一个公有账号</div>';
 for(const item of $$('.pool-item')){item.onclick=e=>{if(e.target.closest('button'))return;const i=accounts.findIndex(a=>a.id===item.dataset.account);if(e.shiftKey&&anchor!==null){for(let n=Math.min(i,anchor);n<=Math.max(i,anchor);n++)selection.add(accounts[n].id)}else{selection.has(item.dataset.account)?selection.delete(item.dataset.account):selection.add(item.dataset.account);anchor=i}renderManage()};item.onkeydown=e=>{if(e.key===' '){e.preventDefault();item.click()}};}

 for(const b of $$('[data-edit-account]'))b.onclick=()=>editAccount(accounts.find(a=>a.id===b.dataset.editAccount));
 $('#users').innerHTML=users.length?users.map(u=>'<article class="user-card" data-user="'+u.id+'"><div class="user-head"><input type="checkbox" data-select-user="'+u.id+'" aria-label="选择用户 '+esc(u.name)+'"><h3>'+esc(u.name)+'</h3><span class="role">'+({viewer:'只读',editor:'编辑者',supervisor:'主管'}[u.role])+'</span></div><p>账号复制权限单独分配，与上述角色无关。</p><div>'+accounts.filter(a=>a.grants.includes(u.id)).map(a=>'<span class="grant-chip">'+esc(a.name)+'<button data-remove-grant="'+a.id+'" data-user="'+u.id+'" aria-label="移除授权">×</button></span>').join('')+'</div><div class="task-buttons"><button data-grant-selected="'+u.id+'">分配所选账号</button><button data-edit-user="'+u.id+'">编辑</button><button data-delete-user="'+u.id+'" class="danger">删除用户</button></div></article>').join(''):'<div class="empty-state">先添加用户，再将账号拖到这里</div>';

 for(const b of $$('[data-remove-grant]'))b.onclick=async()=>{try{await change({action:'grant.set',accountIds:[b.dataset.removeGrant],userIds:[b.dataset.user],remove:true});toast('已移除授权')}catch(e){toast(e.message)}};
 for(const b of $$('[data-grant-selected]'))b.onclick=()=>grant({userIds:[b.dataset.grantSelected]});
 for(const b of $$('[data-edit-user]'))b.onclick=()=>editUser(users.find(u=>u.id===b.dataset.editUser));
 for(const b of $$('[data-delete-user]'))b.onclick=()=>deleteUsers([b.dataset.deleteUser]);
 for(const box of $$('[data-select-user]'))box.onchange=()=>{const count=$$('[data-select-user]:checked').length;$('#delete-users').hidden=false;$('#delete-users').textContent='删除所选 '+count+' 位用户';$('#select-users').textContent=count===users.length?'取消全选':'全选用户'};
 const tokens=state.tokens.filter(t=>t.repoIds.includes(manageRepo));$('#tokens').innerHTML=tokens.length?tokens.map(t=>'<div class="token-row"><div class="token-description"><strong>'+esc(t.label)+'</strong><span class="link-status">'+(t.revokedAt?'已撤销':'生效中')+'</span><small>'+esc(t.scopes.map(s=>({edit:'告示板编辑',copy:'账号复制',manage:'授权管理'}[s])).join(' · '))+' / '+esc(new Date(t.createdAt).toLocaleDateString('zh-CN'))+'</small></div><button data-edit-token="'+t.id+'" '+(t.revokedAt?'disabled':'')+'>权限</button><button data-revoke-token="'+t.id+'" '+(t.revokedAt?'disabled':'')+'>'+(t.revokedAt?'已撤销':'撤销链接')+'</button></div>').join(''):'<div class="empty-state"><h3>暂无专属链接</h3><p>添加用户后，可配置仅复制、编辑或管理权限的链接。</p></div>';
 for(const b of $$('[data-edit-token]'))b.onclick=()=>editToken(state.tokens.find(t=>t.id===b.dataset.editToken));
 for(const b of $$('[data-revoke-token]'))b.onclick=async()=>{if(confirm('撤销这个链接？已打开页面的持有人也会失去对应权限。'))try{await change({action:'token.revoke',id:b.dataset.revokeToken});toast('链接已撤销')}catch(e){toast(e.message)}};
 $('#storage-detail').textContent=state.storage.github?'当前版本 '+state.version+'；仓库已提交版本 '+state.storage.committedVersion+(state.storage.pending?'，'+state.storage.pending+' 次变更待写入仓库。自动同步每 5 分钟运行一次。':'，内容和追加历史均已入库。'):'仓库同步服务尚未连接，不能标记内容已入 GitHub。';$('#sync-github').hidden=true;
 $('#identity-note').textContent='GitHub 验证身份；非成员只读。专属链接按单独授权生效。';
}
async function grant(extra){if(!selection.size)return toast('请先选择公有账号');try{await change({action:'grant.set',repoId:manageRepo,accountIds:[...selection],userIds:[],...extra});toast('授权已更新')}catch(e){toast(e.message)}}
function editToken(t){openDialog('修改链接权限',[field('label','链接名称','text',t.label,{required:true,max:100}),...['copy','edit','manage'].filter(k=>k!=='manage'||state.actor.supervisor).map(k=>({type:'html',value:'<label class="check"><input type="checkbox" name="'+k+'" '+(t.scopes.includes(k)?'checked':'')+'>'+({copy:'允许复制已分配账号',edit:'允许编辑（需用户为编辑者）',manage:'允许管理（需用户为主管）'}[k])+'</label>'}))],f=>change({action:'token.update',id:t.id,label:f.get('label'),scopes:['copy','edit','manage'].filter(k=>f.get(k))}))}
function field(name,label,type='text',value='',opts={}){return {name,label,type,value,...opts}}
function openDialog(title,fields,save){const promptLink=$('#dialog-task-prompts');promptLink.hidden=true;promptLink.onclick=null;currentFormScope=crypto.randomUUID();dialogSave=save;$('#dialog-title').textContent=title;$('#form-error').textContent='';$('#fields').innerHTML=fields.map(f=>{if(f.type==='html')return f.value;const attrs=(f.type==='number'?' step="any"':'')+(f.readonly?' readonly':'')+(f.required?' required':'')+(f.max?' maxlength="'+f.max+'"':'');return '<label class="field">'+esc(f.label)+(f.type==='textarea'?'<textarea name="'+f.name+'" rows="5"'+attrs+'>'+esc(f.value)+'</textarea>':f.type==='select'?'<select name="'+f.name+'">'+f.options.map(o=>'<option value="'+esc(o.value)+'" '+(String(o.value)===String(f.value)?'selected':'')+'>'+esc(o.label)+'</option>').join('')+'</select>':'<input name="'+f.name+'" type="'+f.type+'" value="'+esc(f.value)+'"'+attrs+'>')+(f.help?'<small>'+esc(f.help)+'</small>':'')+'</label>'}).join('');$('#save').hidden=!save;$('#save').disabled=false;$('#cancel').textContent=save?'取消':'关闭';$('#dialog').showModal()}
async function editTask(t,readonly=false){
 const repos=state.repos.filter(r=>readonly||r.canEdit);if(!repos.length)return toast('先添加项目，再添加事项');
 const d=directoryValue||{members:[]};
 const options=field=>{const list=d.members.map(m=>({value:m.login,label:m.login+(m.name&&m.name!==m.login?' · '+m.name:'')})),current=personLabel(t?.[field]||(field==='proposer'?(state.actor.githubLogin||state.actor.name):''));if(current&&!list.some(o=>o.value===current))list.push({value:current,label:current+'（原记录）'});return field==='assignee'?[{value:'',label:'未认领'},...list]:list;};
 const base=t?draftBase(t):undefined,baseVersion=state.version;
 const fields=[field('repoId','所属项目','select',t?.repoId||$('#project-filter').value||repos[0].id,{options:repos.map(r=>({value:r.id,label:r.name}))}),field('title','事项标题','text',t?.title||'',{required:true,max:180}),field('body','详细说明','textarea',t?.body||'',{max:10000}),field('repositoryUrl','仓库地址','url',t?.repositoryUrl||''),field('personalRepositoryUrl','个人仓库地址','url',t?.personalRepositoryUrl||''),field('column','栏目','select',t?.column??6,{options:state.columns.map((label,value)=>({label,value}))}),field('proposer','提出人','select',personLabel(t?.proposer||state.actor.githubLogin||state.actor.name),{required:true,options:options('proposer')}),field('assignee','认领人','select',personLabel(t?.assignee),{options:options('assignee')}),field('host','BUG 所在主机','text',t?.host||'',{max:200}),field('finisher','完成者','text',t?.finisher||'',{max:100})];
 fields.push({type:'html',value:'<p>可开发池免费；首次上架按当前权重 × '+Math.round((state.points?.rules.listingRate||0.25)*100)+'% 收费，等待与已批准阻塞等级另计加价。'+(t?.pointQuote?'当前各栏报价：'+state.columns.map((c,i)=>esc(c)+' '+t.pointQuote.listing[i]+' 分').join('；')+'。':'')+'扣费前自动结算当日赠送；重复编辑不收上架费。置顶事项变更位置或栏目另收调位费。</p>'});
 openDialog(readonly?'事项详情':t?'编辑事项':'添加事项',fields,readonly?null:f=>change({action:'task.save',id:t?.id,base,baseVersion,baseRevision:t?.revision??t?.updatedAt,peopleValidated:!!directoryValue,repoId:f.get('repoId'),title:f.get('title'),body:f.get('body'),repositoryUrl:f.get('repositoryUrl'),personalRepositoryUrl:f.get('personalRepositoryUrl'),column:+f.get('column'),proposer:f.get('proposer'),assignee:f.get('assignee'),host:f.get('host'),finisher:f.get('finisher')}));
 if(t&&state.repos.some(r=>r.id===t.repoId&&r.canEdit)){
  const button=$('#dialog-task-prompts');
  button.hidden=false;
  button.onclick=()=>jumpToTaskPrompts(t.id);
 }
 if(readonly)for(const e of $$('#fields input, #fields textarea, #fields select'))e.disabled=true;else{bindRepositorySuggestions();const scope=currentFormScope;loadPeopleDirectory().then(d=>updatePeopleOptions(d,scope)).catch(()=>{});}
}
function editProject(r){openDialog(r?'编辑项目':'新建项目',[field('name','项目名称','text',r?.name||'',{required:true,max:100}),field('url','组织 / 仓库地址','url',r?.url||'',{required:true,help:'例如 https://github.com/组织名/仓库名'})],f=>change({action:'repo.save',id:r?.id,name:f.get('name'),url:f.get('url')}));bindRepositorySuggestions();}
function editUser(u){const repoId=u?.repoId||state.repos.find(r=>r.id===manageRepo&&r.canManage)?.id||state.repos.find(r=>r.canManage)?.id;const project=state.repos.find(r=>r.id===repoId);const roles=[{value:'viewer',label:'告示板只读'},{value:'editor',label:'告示板编辑'}];if(u?.role==='supervisor'&&[215798043,311221020].includes(Number(u.githubId)))roles.push({value:'supervisor',label:'主管（固定成员）'});if(u?.role==='supervisor'&&!state.actor.supervisor)return toast('只有主管可以编辑主管用户');openDialog(u?'编辑用户':'添加用户',[...managementProjectFields(project),field('name','GitHub 用户名','text',u?.githubLogin||u?.name||'',{required:true,max:39,help:'必须是真实 GitHub 用户；服务端会验证账号。'}),field('role','告示板与管理权限','select',u?.role||'viewer',{options:roles})],async f=>{const target=await resolveManagementProject(f,repoId);return change({action:'user.save',id:u?.id,repoId:target,name:f.get('name'),identity:'',role:f.get('role')})})}
function editAccount(a){const repoId=a?.repoId||null;openDialog(a?'更新账号 URL':'添加公有账号',[field('url','账号 URL','url','',{required:true,help:a?'保存后更新该账号，已有分配保留。':''})],async f=>{const value=String(f.get('url')).trim();const target=repoId;return change({action:'account.save',id:a?.id,repoId:target,name:a?.name||new URL(value).hostname,url:value})})}

async function issueToken(){const users=state.users.filter(u=>u.repoId===manageRepo&&(state.actor.supervisor||u.role!=='supervisor'));if(!users.length){openDialog('配置访问链接 · 新用户',[...managementProjectFields(state.repos.find(r=>r.id===manageRepo)),field('name','GitHub 用户名','text','',{required:true,max:39}),field('label','链接名称','text','',{max:100}),{type:'html',value:'<p class="panel-hint">创建只读用户并签发账号复制链接；账号分配和额外权限可在用户卡片中调整。</p>'}],async f=>{const repoId=await resolveManagementProject(f,manageRepo);await change({action:'user.save',repoId,name:f.get('name'),role:'viewer'});const user=state.users.find(u=>u.repoId===repoId&&(u.githubLogin||u.name).toLowerCase()===String(f.get('name')).trim().toLowerCase());if(!user)throw Error('用户已保存，请刷新后配置链接');const r=await change({action:'token.create',userId:user.id,label:f.get('label')||user.name,scopes:['copy']});return {issued:r.token}});return;}openDialog('签发专属访问链接',[field('userId','授予用户','select',users[0].id,{options:users.map(u=>({value:u.id,label:u.name}))}),field('label','链接名称','text','',{max:100}),{type:'html',value:'<label class="check"><input type="checkbox" name="copy" checked>允许复制已分配的公有账号</label><label class="check"><input type="checkbox" name="edit">允许编辑告示板（需用户为编辑者）</label>'+(state.actor.supervisor?'<label class="check"><input type="checkbox" name="manage">允许管理授权（需用户为主管）</label>':'')}],async f=>{const scopes=['copy','edit','manage'].filter(k=>f.get(k));if(!scopes.length)throw Error('至少选择一种权限');const r=await change({action:'token.create',userId:f.get('userId'),label:f.get('label')||users.find(u=>u.id===f.get('userId')).name,scopes});return {issued:r.token}})}
$('#form').onsubmit=async e=>{e.preventDefault();if(!dialogSave)return;$('#save').disabled=true;$('#form-error').textContent='';try{const result=await dialogSave(new FormData(e.target));for(const input of $$('#fields input[type=password]'))input.value='';$('#dialog').close();if(result?.issued){const link=new URL(CONFIG.frontendUrl||location.href);link.hash='token='+result.issued;openDialog('保存这个访问链接',[field('link','链接仅显示一次，请妥善保存','text',link.href,{readonly:true}),{type:'html',value:'<button type="button" id="copy-issued" class="primary" style="margin-top:15px">复制链接</button>'}],null);$('#copy-issued').onclick=()=>copyText(link.href)}else toast(result?.discarded?'已采用服务器版本':'已保存')}catch(err){$('#form-error').textContent=err.message}finally{$('#save').disabled=false}};
$('#cancel').onclick=$('#close-dialog').onclick=()=>$('#dialog').close();
$('#mode').onclick=()=>{if(!state.actor.edit){toast('当前为只读权限，无法开启编辑模式');return}editing=!editing;sessionStorage.setItem('board-mode',editing?'edit':'read');document.cookie='board_mode='+(editing?'edit':'read')+'; Path='+authorizationPath()+'; Secure; SameSite=Strict; Max-Age=1209600';render()};
for(const tab of $$('.tab'))tab.onclick=()=>{view=tab.dataset.view;render();refresh();liveController?.abort()};
$('#search').oninput=renderBoard;$('#project-filter').onchange=renderBoard;$('#refresh').onclick=async()=>{toast(refreshing?'正在刷新…':pendingMutations?'正在保存，稍后刷新':'正在刷新…');await refresh();if(!refreshing&&!pendingMutations)toast('页面已刷新')};
$('#add-task').onclick=()=>editTask();$('#add-project').onclick=()=>editProject();$('#edit-project').onclick=()=>editProject(state.repos.find(r=>r.id===manageRepo));$('#add-user').onclick=()=>editUser();$('#add-account').onclick=()=>editAccount();$('#issue-token').onclick=issueToken;
$('#manage-repo').onchange=()=>{manageRepo=$('#manage-repo').value;selection.clear();anchor=null;renderManage()};
$('#select-all').onclick=()=>{const all=state.accounts.filter(a=>!a.repoId||a.repoId===manageRepo);if(!all.length){toast('当前项目暂无公有账号');return}selection=selection.size===all.length?new Set():new Set(all.map(a=>a.id));renderManage()};
$('#grant-all').onclick=()=>{if(!selection.size){toast('尚未选择账号，请勾选账号池中的账号');return}if(!state.users.some(u=>u.repoId===manageRepo)){toast('当前项目暂无可分配的用户');return}if(confirm('将所选账号分配给当前仓库的所有用户？'))grant({all:true})};$('#clear-all').onclick=()=>{if(!selection.size){toast('尚未选择账号，请勾选账号池中的账号');return}if(confirm('清空所选账号的全部用户授权？账号本身和历史记录会保留。'))grant({clear:true})};
$('#logout').onclick=async()=>{toast('正在退出授权…');try{await api('logout',{});clearAuthorization();sessionStorage.setItem('board-auto-login','signed-out');editing=false;await refresh();toast('已退出链接授权')}catch(e){toast(e.message)}};
function historyRows(events){return events.map(e=>'<div class="history-item"><strong>'+esc(actions[e.action]||e.action)+'</strong><br><small>'+esc(new Date(e.time).toLocaleString('zh-CN'))+' · '+esc(e.actor)+' · #'+e.seq+'</small><pre>'+esc(JSON.stringify(e.detail,null,2))+'</pre></div>').join('')}
$('#history').onclick=async()=>{
 openDialog('完整变更记录',[{type:'html',value:'<div id="history-list"></div><button type="button" id="history-more" hidden>加载更早记录</button>'}],null);
 const scope=currentFormScope;
 const isCurrent=()=>currentFormScope===scope&&$('#dialog').open;
 const list=$('#history-list'),more=$('#history-more');
 let page,pending=false;
 try{
  page=await api('history?limit=50');
  if(!isCurrent())return;
  $('#dialog-title').textContent='完整变更记录 · 共 '+page.total+' 条';
  list.innerHTML=historyRows(page.events)||'还没有变更记录';
  more.hidden=!page.nextBefore;
 }catch(error){if(isCurrent())$('#form-error').textContent=error.message;return}
 more.onclick=async()=>{
  if(pending||!page.nextBefore)return;
  pending=true;
  try{
   page=await api('history?limit=50&before='+page.nextBefore);
   if(!isCurrent())return;
   list.insertAdjacentHTML('beforeend',historyRows(page.events));
   more.hidden=!page.nextBefore;
  }catch(error){if(isCurrent())$('#form-error').textContent=error.message}
  finally{pending=false}
 };
};
$('#sync-github').onclick=async()=>{try{$('#sync-github').disabled=true;const r=await api('sync',{});toast('已同步 '+r.count+' 条公开历史')}catch(e){toast(e.message)}finally{$('#sync-github').disabled=!state.storage.github}};
$('#export-history').onclick=async()=>{toast('正在导出历史记录…');try{let before=null,events=[];do{const page=await api('history?limit=200'+(before?'&before='+before:''));events.push(...page.events.filter(e=>e.visibility==='public'));before=page.nextBefore}while(before);const blob=new Blob([JSON.stringify(events.reverse(),null,2)],{type:'application/json'});const link=URL.createObjectURL(blob),a=document.createElement('a');a.href=link;a.download='noticeboard-complete-public-history.json';a.click();setTimeout(()=>URL.revokeObjectURL(link),1000);toast('已导出全部 '+events.length+' 条公开记录')}catch(e){toast(e.message)}};
(async()=>{if(CONFIG.publicSnapshot){state={...CONFIG.publicSnapshot,tasks:CONFIG.publicSnapshot.tasks.filter(t=>t.column===4),views:['accepted'],offlineSnapshot:true};render();$('#sync-status').textContent='正在连接共享服务…';}const authError=await consumeAuthorizationFragment();await refresh();if(authError)$('#notice').textContent='授权未完成，当前仅可查看。'+authError;recoverIntents();if(state?.actor?.edit)loadPeopleDirectory().catch(()=>{});startLiveUpdates()})();

async function consumeAuthorizationFragment(){
 const hash=location.hash;
 const fragment=new URLSearchParams(hash.slice(1));
 const githubSession=fragment.get('github-session');
 const token=githubSession||fragment.get('session')||fragment.get('admin')||fragment.get('token')||fragment.get('edit');
 if(!token)return '';
 const cleanUrl=location.pathname+location.search;
 history.replaceState(null,'',cleanUrl);
 try{
  if(githubSession)await restoreGithubSession(token);
  else await activateToken(token);
  editing=true;
  return '';
 }catch(error){
  sessionToken='';
  const retryable=error.status>=500||error.name==='TypeError'||error.message.startsWith('连接超时');
  if(retryable&&!location.hash){
   history.replaceState(null,'',cleanUrl+hash);
   return error.message+' 可刷新本页重试。';
  }
  return error.message;
 }
}
window.addEventListener('hashchange',async()=>{if(!location.hash)return;const error=await consumeAuthorizationFragment();await refresh();if(error)$('#notice').textContent='授权未完成。'+error});
window.addEventListener('storage',event=>{
 if(event.key!=='board-auth-changed')return;
 const next=readAuthorizationCookie();
 if(!next||next===sessionToken)return;
 sessionToken=next;
 sessionStorage.setItem('board-session',next);
 sessionStorage.setItem('board-mode','edit');
 refresh();
});

$('#authorize').onclick=()=>{
 const url=new URL('/auth/github',CONFIG.apiBase||location.origin);
 if(window.self!==window.top){window.open(url.href,'_blank','noopener');return}
 location.assign(url.href);
};

async function deleteUsers(ids){if(!ids.length)return toast('先选择用户');if(!confirm('删除 '+ids.length+' 个用户，并撤销其全部授权链接？历史保留。')){toast('已取消删除用户');return;}try{await change({action:'user.archive',ids});toast('用户权限与链接已撤销')}catch(e){toast(e.message)}}
$('#delete-accounts').onclick=async()=>{if(!selection.size)return toast('先选择公有账号');if(!confirm('删除所选 '+selection.size+' 个公有账号？所有人将无法再复制，历史保留。')){toast('已取消删除账号');return;}try{await change({action:'account.archive',ids:[...selection]});selection.clear();toast('所选账号已删除')}catch(e){toast(e.message)}};
$('#select-users').onclick=()=>{const boxes=$$('[data-select-user]');if(!boxes.length){toast('当前项目暂无用户');return}const selected=boxes.every(b=>b.checked);boxes.forEach(b=>b.checked=!selected);if(boxes[0])boxes[0].onchange()};
$('#delete-users').onclick=()=>deleteUsers($$('[data-select-user]:checked').map(b=>b.dataset.selectUser));
installPointerDrag({acceptedTarget:id=>({column:4,order:[id,...state.tasks.filter(t=>t.repoId===state.tasks.find(v=>v.id===id)?.repoId&&t.column===4&&t.id!==id).sort((a,b)=>a.rank-b.rank).map(t=>t.id)]}),allowed:handle=>!!state&&editing&&(handle.dataset.dragKind==='account'?state.actor.manage:state.actor.edit),selectAccount:id=>{if(!selection.has(id))selection=new Set([id]);for(const n of $$('.pool-item')){n.classList.toggle('selected',selection.has(n.dataset.account));n.querySelector('input').checked=selection.has(n.dataset.account)}$('#selection-count').textContent='已选 '+selection.size+' 项'},describe:item=>item.kind==='account'?'分配 '+selection.size+' 个公有账号':item.kind==='repo'?'移动项目':'移动事项',drop:async item=>{dragTask=item.id;$('#sync-status').textContent='正在保存移动…';try{if(item.kind==='task'){if(item.target.column===4&&view!=='accepted'){view='accepted';render();}await change({action:'task.place',id:item.id,...item.target});if(item.target.column===4&&view!=='accepted'){view='accepted';render()}}if(item.kind==='repo')await change({action:'repo.place',id:item.id,order:[...item.source.parentNode.querySelectorAll('.project-shell')].map(n=>n.dataset.repoId)});if(item.kind==='account')await change({action:'grant.set',accountIds:[...selection],userIds:[item.target.userId]});toast('拖拽结果已保存');return true}catch(e){toast('目标位置已保留，尚未确认保存：'+e.message);return true}finally{dragTask=null}}});



function authorizationPath(){return location.pathname.startsWith('/team-noticeboard')?'/team-noticeboard/':'/'}
function readAuthorizationCookie(){const match=/(?:^|;\s*)board_auth=([^;]+)/.exec(document.cookie);return match?decodeURIComponent(match[1]):''}
function persistAuthorization(key){sessionToken=key;sessionStorage.setItem('board-session',key);sessionStorage.setItem('board-mode','edit');document.cookie='board_mode=edit; Path='+authorizationPath()+'; Secure; SameSite=Strict; Max-Age=1209600';document.cookie='board_auth='+encodeURIComponent(key)+'; Path='+authorizationPath()+'; Secure; SameSite=Strict; Max-Age=1209600';localStorage.setItem('board-auth-changed',crypto.randomUUID())}
function readModeCookie(){return /(?:^|;\s*)board_mode=(edit|read)/.exec(document.cookie)?.[1]||''}
function clearAuthorization(){sessionToken='';sessionStorage.removeItem('board-session');sessionStorage.removeItem('board-mode');document.cookie='board_auth=; Path='+authorizationPath()+'; Secure; SameSite=Strict; Max-Age=0';document.cookie='board_mode=; Path='+authorizationPath()+'; Secure; SameSite=Strict; Max-Age=0'}
async function restoreGithubSession(key){
 sessionToken=key;
 const snapshot=await api('state');
 if(!snapshot.actor?.signedIn||!snapshot.actor.githubId){
  throw Object.assign(new Error('告示板没有收到有效的 GitHub 会话，请重新登录。'),{status:403});
 }
 persistAuthorization(key);
 applyStateUpdate(snapshot);
}
async function activateToken(key){const previous=sessionToken;sessionToken=key;try{const response=await api('session',{token:key});persistAuthorization(response.session||key)}catch(error){sessionToken=previous;throw error}}

$('#supervisor-link').onclick=async()=>{toast('正在签发主管身份链接…');try{const r=await api('supervisor-link',{});openDialog('主管免登录链接',[field('link','直接打开即获得主管权限','text',r.url,{readonly:true,help:'有效期至 '+new Date(r.expiresAt).toLocaleString('zh-CN')}),{type:'html',value:'<button type="button" id="copy-supervisor">复制主管链接</button>'}],null);$('#copy-supervisor').onclick=()=>copyText(r.url)}catch(e){toast(e.message)}};

function permissionSummary(s){const a=s.actor;if(a.id==='anonymous')return '访客 · 仅可查看第四页已验收';if(a.supervisor)return '主管 · 全部项目 · 编辑、账号与权限管理';const editable=s.repos.filter(r=>r.canEdit),managed=s.repos.filter(r=>r.canManage);const rights=[];if(editable.length)rights.push('编辑 '+editable.length+' 个项目');if(managed.length)rights.push('管理 '+managed.length+' 个项目');if(a.canAccounts)rights.push(a.organizationMember?'查看默认账号池及已授权账号':'查看已授权账号');if(!rights.length)rights.push('仅可查看第四页已验收');return (a.signedIn?'GitHub 身份':'专属链接已授权')+' · '+rights.join(' · ')}

function managementProjectFields(project){return project?[field('project','所属项目','text',project.name,{readonly:true})]:[field('projectUrl','所属 GitHub 仓库','url','',{required:true,help:'当前没有项目。保存时自动建立此项目，无需离开表单。'}),field('projectName','项目名称（可留空）','text','',{max:100})]}
async function resolveManagementProject(f,repoId){if(repoId)return repoId;const repoUrl=String(f.get('projectUrl')||'').trim();const existing=state.repos.find(r=>r.url.replace(/\/$/,'')===repoUrl.replace(/\/$/,''));if(existing?.canManage)return existing.id;const name=String(f.get('projectName')||'').trim()||new URL(repoUrl).pathname.replace(/\/$/,'').split('/').pop();await change({action:'repo.save',name,url:repoUrl});const created=state.repos.find(r=>r.url.replace(/\/$/,'')===repoUrl.replace(/\/$/,''));if(!created)throw Error('项目保存后未能取得最新数据，请重试保存');manageRepo=created.id;return created.id}

window.addEventListener('error',event=>{if(event.error)toast('操作未完成：'+event.error.message)});window.addEventListener('unhandledrejection',event=>{toast('操作未完成：'+(event.reason?.message||'请重试'))});

// Keep environment-linked accounts current without changing board refresh behavior.
