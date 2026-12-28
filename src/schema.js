// ==================== دیتابیس: ساخت خودکار جدول‌ها ====================

const initializedSchemas=new WeakSet();
async function ensureColumn(env,table,column,definition){
  try{await env.DB.prepare("ALTER TABLE "+table+" ADD COLUMN "+column+" "+definition).run()}
  catch(e){
    const columns=await env.DB.prepare("PRAGMA table_info("+table+")").all();
    if(!columns.results.some(c=>c.name===column))throw e;
  }
}
async function ensureSchema(env) {
  if (initializedSchemas.has(env.DB)) return;
  const q = (sql) => env.DB.prepare(sql);
  await migrateFlows(env);
  await env.DB.batch([
    q("CREATE TABLE IF NOT EXISTS budget_daily(day TEXT,kind TEXT,spent INTEGER NOT NULL,calls INTEGER NOT NULL,reported INTEGER DEFAULT 0,PRIMARY KEY(day,kind))"),
    q("CREATE TABLE IF NOT EXISTS repair_counts(day TEXT,area TEXT,code TEXT,n INTEGER,last_at INTEGER,PRIMARY KEY(day,area,code))"),
    q("CREATE TABLE IF NOT EXISTS repair_recipes(id TEXT PRIMARY KEY,title TEXT,data TEXT,enabled INTEGER,created INTEGER)"),
    q("CREATE TABLE IF NOT EXISTS source_cache(id TEXT PRIMARY KEY,owner TEXT NOT NULL,data TEXT NOT NULL,expires INTEGER NOT NULL)"),
    q("CREATE TABLE IF NOT EXISTS workspaces(owner TEXT,name TEXT,notes TEXT NOT NULL,touched INTEGER,PRIMARY KEY(owner,name))"),
    q("CREATE TABLE IF NOT EXISTS turn_inbox(seq INTEGER PRIMARY KEY AUTOINCREMENT,owner TEXT NOT NULL,uid INTEGER NOT NULL,payload TEXT NOT NULL,created INTEGER NOT NULL,lease TEXT,until_ms INTEGER DEFAULT 0,reply TEXT,UNIQUE(owner,uid))"),
    q("CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT, role TEXT, content TEXT, created_at INTEGER)"),
    q("CREATE TABLE IF NOT EXISTS memories (id INTEGER PRIMARY KEY AUTOINCREMENT, content TEXT UNIQUE, created_at INTEGER)"),
    q("CREATE TABLE IF NOT EXISTS memory_archive (source_id INTEGER PRIMARY KEY,chat_id TEXT NOT NULL,role TEXT NOT NULL,excerpt TEXT NOT NULL,created_at INTEGER NOT NULL)"),
    q("CREATE INDEX IF NOT EXISTS idx_memory_archive_chat ON memory_archive(chat_id,source_id)"),
    q("CREATE INDEX IF NOT EXISTS idx_messages_chat_id ON messages(chat_id,id)"),
    q("CREATE TABLE IF NOT EXISTS memory_vectors (kind TEXT NOT NULL,ref_id INTEGER NOT NULL,model TEXT NOT NULL,fingerprint TEXT NOT NULL,vector TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(kind,ref_id))"),
    q("CREATE TRIGGER IF NOT EXISTS memory_vec_delete AFTER DELETE ON memories BEGIN DELETE FROM memory_vectors WHERE kind='memory' AND ref_id=OLD.id; END"),
    q("CREATE TRIGGER IF NOT EXISTS memory_vec_update AFTER UPDATE OF content ON memories BEGIN DELETE FROM memory_vectors WHERE kind='memory' AND ref_id=OLD.id; END"),
    q("CREATE TRIGGER IF NOT EXISTS message_vec_delete AFTER DELETE ON messages BEGIN DELETE FROM memory_vectors WHERE kind='message' AND ref_id=OLD.id; END"),
    q("CREATE TRIGGER IF NOT EXISTS memory_archive_vec_delete AFTER DELETE ON memory_archive BEGIN DELETE FROM memory_vectors WHERE kind='archive' AND ref_id=OLD.source_id; END"),
    q("CREATE TABLE IF NOT EXISTS skills (name TEXT PRIMARY KEY, instructions TEXT, updated_at INTEGER)"),
    q("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)"),
    q("CREATE TABLE IF NOT EXISTS processed_updates (update_id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL)"),
    q("CREATE INDEX IF NOT EXISTS idx_processed_updates_created_at ON processed_updates(created_at)"),
    q("CREATE TABLE IF NOT EXISTS credentials (name TEXT PRIMARY KEY, base_url TEXT, header TEXT, prefix TEXT, secret_enc TEXT, created_at INTEGER)"),
    q("CREATE TABLE IF NOT EXISTS pending (id TEXT PRIMARY KEY, chat_id TEXT, kind TEXT, payload TEXT, created_at INTEGER)"),
    q("CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, service TEXT, method TEXT, url TEXT, status INTEGER, approved INTEGER)"),
    q("CREATE TABLE IF NOT EXISTS usage_daily (day TEXT, model TEXT, requests INTEGER NOT NULL DEFAULT 0, ok INTEGER NOT NULL DEFAULT 0, fail INTEGER NOT NULL DEFAULT 0, ms_total INTEGER NOT NULL DEFAULT 0, ms_max INTEGER NOT NULL DEFAULT 0, prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0, total_tokens INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, model))"),
    q("CREATE TABLE IF NOT EXISTS provider_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, ok INTEGER NOT NULL, latency_ms INTEGER NOT NULL, error_code TEXT)"),
    q("CREATE INDEX IF NOT EXISTS idx_provider_events_ts ON provider_events(ts)"),
    q("CREATE TABLE IF NOT EXISTS planner_routines (id TEXT PRIMARY KEY,title TEXT NOT NULL,weekday INTEGER NOT NULL,start_minute INTEGER NOT NULL,duration_minutes INTEGER NOT NULL,start_date TEXT,end_date TEXT,enabled INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL)"),
    q("CREATE TABLE IF NOT EXISTS planner_routine_instances (routine_id TEXT NOT NULL,start_at INTEGER NOT NULL,event_id TEXT NOT NULL,PRIMARY KEY(routine_id,start_at))"),
    q("CREATE INDEX IF NOT EXISTS idx_fixed_event ON planner_routine_instances(event_id)"),
    q("CREATE TABLE IF NOT EXISTS planner_events (id TEXT PRIMARY KEY,title TEXT NOT NULL,notes TEXT,start_at INTEGER NOT NULL,end_at INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'scheduled',source TEXT NOT NULL DEFAULT 'telegram',goal_id TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)"),
    q("CREATE INDEX IF NOT EXISTS idx_planner_events_time ON planner_events(start_at,end_at,status)"),
    q("CREATE TABLE IF NOT EXISTS planner_goals (id TEXT PRIMARY KEY,title TEXT NOT NULL,description TEXT,deadline_at INTEGER,weekly_minutes INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'active',created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)"),
    q("CREATE TABLE IF NOT EXISTS planner_reminders (id TEXT PRIMARY KEY,chat_id TEXT NOT NULL,title TEXT NOT NULL,message TEXT,remind_at INTEGER NOT NULL,sent_at INTEGER,created_at INTEGER NOT NULL)"),
    q("CREATE INDEX IF NOT EXISTS idx_planner_reminders_due ON planner_reminders(remind_at,sent_at)"),
    q("CREATE TABLE IF NOT EXISTS planner_logs (id INTEGER PRIMARY KEY AUTOINCREMENT,event_id TEXT NOT NULL,outcome TEXT NOT NULL,reason TEXT,created_at INTEGER NOT NULL)"),
    q("CREATE INDEX IF NOT EXISTS idx_planner_logs_event ON planner_logs(event_id,created_at)"),
    q("CREATE TABLE IF NOT EXISTS planner_preferences (key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL)"),
    q("CREATE TABLE IF NOT EXISTS automations (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, name TEXT NOT NULL, prompt TEXT NOT NULL, schedule TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, next_run INTEGER NOT NULL, last_run INTEGER, retries INTEGER NOT NULL DEFAULT 0, max_retries INTEGER NOT NULL DEFAULT 3, created_at INTEGER NOT NULL)"),
    q("CREATE TABLE IF NOT EXISTS agent_tasks (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL, role TEXT NOT NULL, task TEXT NOT NULL, status TEXT NOT NULL, result TEXT, model TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)"),
    q("CREATE INDEX IF NOT EXISTS idx_agent_tasks_created ON agent_tasks(created_at)"),
    q("CREATE TABLE IF NOT EXISTS agent_memories (role TEXT PRIMARY KEY, content TEXT NOT NULL, updated_at INTEGER NOT NULL)"),
    q("CREATE TABLE IF NOT EXISTS improvement_proposals (id TEXT PRIMARY KEY, title TEXT NOT NULL, summary TEXT NOT NULL, risk TEXT NOT NULL, test_plan TEXT NOT NULL, files_json TEXT NOT NULL, status TEXT NOT NULL, pr_url TEXT, pr_number INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)"),
    q("CREATE TABLE IF NOT EXISTS model_settings (provider TEXT PRIMARY KEY, secret_enc TEXT, enabled INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL)"),
    q("CREATE TABLE IF NOT EXISTS durable_jobs (id TEXT PRIMARY KEY,chat_id TEXT NOT NULL,kind TEXT NOT NULL,prompt TEXT NOT NULL,task_kind TEXT NOT NULL,allow_web INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL,steps_json TEXT NOT NULL,outputs_json TEXT NOT NULL,step_index INTEGER NOT NULL DEFAULT 0,result TEXT,model TEXT,rating INTEGER NOT NULL DEFAULT 0,attempts INTEGER NOT NULL DEFAULT 0,error TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,next_run INTEGER NOT NULL,lease_token TEXT,lease_until INTEGER,notify INTEGER NOT NULL DEFAULT 0,notify_lease INTEGER,notified_at INTEGER)"),
    q("CREATE INDEX IF NOT EXISTS idx_durable_jobs_due ON durable_jobs(chat_id,status,next_run)"),
    q("CREATE INDEX IF NOT EXISTS idx_durable_jobs_history ON durable_jobs(chat_id,kind,created_at)"),
    q("CREATE TABLE IF NOT EXISTS experience_daily (day TEXT NOT NULL,kind TEXT NOT NULL,subject TEXT NOT NULL,context TEXT NOT NULL,ok INTEGER NOT NULL DEFAULT 0,fail INTEGER NOT NULL DEFAULT 0,ms_total INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(day,kind,subject,context))"),
    q("CREATE TABLE IF NOT EXISTS proactive_slots (slot TEXT PRIMARY KEY,created_at INTEGER NOT NULL)"),
    q("CREATE TABLE IF NOT EXISTS proactive_outbox (id TEXT PRIMARY KEY,kind TEXT NOT NULL,text TEXT NOT NULL,created_at INTEGER NOT NULL,claim_until INTEGER,sent_at INTEGER)"),
    q("CREATE INDEX IF NOT EXISTS idx_proactive_pending ON proactive_outbox(sent_at,created_at)")
  ]);
  // Backward-compatible migration for databases created before memory categories.
  const memoryColumns = await env.DB.prepare("PRAGMA table_info(memories)").all();
  if (!(memoryColumns.results || []).some((column) => column.name === "category")) {
    await ensureColumn(env,"memories","category","TEXT NOT NULL DEFAULT 'general'");
  }
  const skillColumns = await env.DB.prepare("PRAGMA table_info(skills)").all();
  if (!(skillColumns.results || []).some((column) => column.name === "enabled")) {
    await ensureColumn(env,"skills","enabled","INTEGER NOT NULL DEFAULT 1");
  }
  const usageColumns = await env.DB.prepare("PRAGMA table_info(usage_daily)").all();
  const haveUsage = new Set((usageColumns.results || []).map((column) => column.name));
  for (const [name, type] of [["prompt_tokens", "INTEGER NOT NULL DEFAULT 0"], ["completion_tokens", "INTEGER NOT NULL DEFAULT 0"], ["total_tokens", "INTEGER NOT NULL DEFAULT 0"]]) {
    if (!haveUsage.has(name)) await ensureColumn(env,"usage_daily",name,type);
  }
  await env.DB.prepare("CREATE TRIGGER IF NOT EXISTS clear_fact AFTER DELETE ON memories BEGIN DELETE FROM fact_meta WHERE id=OLD.id; END").run();
  await env.DB.batch([
    q("CREATE TABLE IF NOT EXISTS brain_revisions(seq INTEGER PRIMARY KEY AUTOINCREMENT,fact INTEGER NOT NULL,changed INTEGER NOT NULL,payload TEXT NOT NULL)"),
    q("CREATE INDEX IF NOT EXISTS brain_fact ON brain_revisions(fact,changed)"),
    q("CREATE TRIGGER IF NOT EXISTS brain_forget AFTER DELETE ON memories BEGIN DELETE FROM brain_revisions WHERE fact=OLD.id; END"),
    q("CREATE TABLE IF NOT EXISTS brain_outcomes(id TEXT PRIMARY KEY,kind TEXT,route TEXT,tools TEXT,ok INTEGER,reason TEXT,created INTEGER,rating INTEGER DEFAULT 0)"),
    q("CREATE INDEX IF NOT EXISTS brain_kind ON brain_outcomes(kind,created)")
  ]);
  await ensureReminderSchema(env);
  initializedSchemas.add(env.DB);
}

const initializedReminders=new WeakSet();
async function ensureReminderSchema(env){
  if(initializedReminders.has(env.DB))return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS planner_reminders (id TEXT PRIMARY KEY,chat_id TEXT NOT NULL,title TEXT NOT NULL,message TEXT,remind_at INTEGER NOT NULL,sent_at INTEGER,created_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_planner_reminders_due ON planner_reminders(remind_at,sent_at)")
  ]);
  const reminderColumns = [
    ["claimed_at","INTEGER"],["claim_token","TEXT"],["attempts","INTEGER NOT NULL DEFAULT 0"],
    ["next_attempt_at","INTEGER"],["last_error","TEXT"]
  ];
  let names = new Set((await env.DB.prepare("PRAGMA table_info(planner_reminders)").all()).results.map(c=>c.name));
  for(const [name,type] of reminderColumns){
    if(names.has(name))continue;
    try{await env.DB.prepare("ALTER TABLE planner_reminders ADD COLUMN "+name+" "+type).run()}
    catch(error){ // another isolate may have completed the same additive migration
      names=new Set((await env.DB.prepare("PRAGMA table_info(planner_reminders)").all()).results.map(c=>c.name));
      if(!names.has(name))throw error;
    }
  }
  initializedReminders.add(env.DB);
}
