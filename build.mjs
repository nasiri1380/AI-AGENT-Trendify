import {readFileSync,writeFileSync} from "node:fs";
const parts=["config", "webhook", "replies", "agent", "planner", "exams", "tools", "voice", "memory", "jobs", "learning", "commands", "providers", "telegram", "mobile", "backup", "dashboard", "schema", "services", "approvals", "deployment", "files", "navigation", "workspace", "routing", "vault","agenda","retrieval","discovery","assistant","repair","maintenance","budget","registry","workflow","gateway","core","brain"];
const code=parts.map(name=>readFileSync(new URL("./src/"+name+".js",import.meta.url),"utf8")).join("\n");
for(const file of ["ai.js","AIUPDATE.js","ai (7).js"])writeFileSync(new URL(file,import.meta.url),code);
