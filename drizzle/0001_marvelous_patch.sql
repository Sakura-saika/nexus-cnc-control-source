CREATE TABLE `machines` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`workshop` text NOT NULL,
	`controller` text NOT NULL,
	`network_host` text NOT NULL,
	`focas_port` integer DEFAULT 8193 NOT NULL,
	`gateway_machine_id` text NOT NULL,
	`capabilities_json` text DEFAULT '{}' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
DELETE FROM `program_revisions`
WHERE `program_id` IN ('valve-body-rough', 'spindle-bracket', 'shaft-turning', 'probe-cycle');
--> statement-breakpoint
DELETE FROM `programs`
WHERE `id` IN ('valve-body-rough', 'spindle-bracket', 'shaft-turning', 'probe-cycle');
--> statement-breakpoint
DELETE FROM `machine_settings`
WHERE `id` IN ('tool-life-warning', 'feed-override-limit', 'macro-500', 'work-offset-g54-z');
--> statement-breakpoint
DELETE FROM `audit_events`
WHERE (`action` = '程序部署' AND `target` = 'CNC-02 · O2048')
   OR (`action` = '网关连接' AND `target` = 'CNC-03')
   OR (`action` = '机床报警' AND `target` = 'CNC-03 · SV0410');
