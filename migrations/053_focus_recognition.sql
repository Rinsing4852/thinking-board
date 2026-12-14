CREATE TABLE focus_recognition_rounds (
 id TEXT PRIMARY KEY,
 plan_id TEXT NOT NULL REFERENCES personal_learning_plans(id) ON DELETE CASCADE,
 status TEXT NOT NULL CHECK(status IN ('active','completed','stale')),
 questions_json TEXT NOT NULL,
 answers_json TEXT NOT NULL DEFAULT '[]',
 created_at TEXT NOT NULL
) STRICT;
CREATE INDEX focus_recognition_plan ON focus_recognition_rounds(plan_id,created_at);
CREATE UNIQUE INDEX focus_recognition_active ON focus_recognition_rounds(plan_id) WHERE status='active';
