CREATE TABLE `audit_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`action` text NOT NULL,
	`target` text NOT NULL,
	`detail` text NOT NULL,
	`severity` text DEFAULT 'info' NOT NULL,
	`actor` text DEFAULT '当前用户' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE `machine_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`group_name` text NOT NULL,
	`label` text NOT NULL,
	`value` text NOT NULL,
	`unit` text DEFAULT '' NOT NULL,
	`min_value` integer NOT NULL,
	`max_value` integer NOT NULL,
	`machine_id` text NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE `program_revisions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`program_id` text NOT NULL,
	`version` integer NOT NULL,
	`content` text NOT NULL,
	`message` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE `programs` (
	`id` text PRIMARY KEY NOT NULL,
	`o_number` text NOT NULL,
	`name` text NOT NULL,
	`category` text NOT NULL,
	`machine_model` text NOT NULL,
	`content` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`deployed_machine` text,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
