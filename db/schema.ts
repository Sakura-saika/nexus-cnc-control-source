import { sql } from "drizzle-orm";
import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const appMigrations = sqliteTable("app_migrations", {
  id: text("id").primaryKey(),
  appliedAt: text("applied_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const machines = sqliteTable("machines", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  workshop: text("workshop").notNull(),
  controller: text("controller").notNull(),
  networkHost: text("network_host").notNull(),
  focasPort: integer("focas_port").notNull().default(8193),
  gatewayMachineId: text("gateway_machine_id").notNull(),
  capabilitiesJson: text("capabilities_json").notNull().default("{}"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const programs = sqliteTable("programs", {
  id: text("id").primaryKey(),
  oNumber: text("o_number").notNull(),
  name: text("name").notNull(),
  category: text("category").notNull(),
  machineModel: text("machine_model").notNull(),
  content: text("content").notNull(),
  status: text("status").notNull().default("draft"),
  version: integer("version").notNull().default(1),
  deployedMachine: text("deployed_machine"),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const programTargets = sqliteTable("program_targets", {
  programId: text("program_id").primaryKey(),
  machineId: text("machine_id").notNull(),
});

export const programRevisions = sqliteTable("program_revisions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  programId: text("program_id").notNull(),
  version: integer("version").notNull(),
  content: text("content").notNull(),
  message: text("message").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const programDeployments = sqliteTable("program_deployments", {
  machineId: text("machine_id").notNull(),
  programId: text("program_id").notNull(),
  oNumber: text("o_number").notNull(),
  version: integer("version").notNull(),
  sha256: text("sha256").notNull(),
  verifiedAt: text("verified_at").notNull(),
}, (table) => [primaryKey({ columns: [table.machineId, table.oNumber] })]);

export const machineSettings = sqliteTable("machine_settings", {
  id: text("id").primaryKey(),
  groupName: text("group_name").notNull(),
  label: text("label").notNull(),
  value: text("value").notNull(),
  unit: text("unit").notNull().default(""),
  minValue: integer("min_value").notNull(),
  maxValue: integer("max_value").notNull(),
  machineId: text("machine_id").notNull(),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const auditEvents = sqliteTable("audit_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  action: text("action").notNull(),
  target: text("target").notNull(),
  detail: text("detail").notNull(),
  severity: text("severity").notNull().default("info"),
  actor: text("actor").notNull().default("当前用户"),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

// Separate durable workspaces keep demonstration data out of production records.
export const fleetWorkspaces = sqliteTable("fleet_workspaces", {
  mode: text("mode").primaryKey(),
  version: integer("version").notNull(),
  data: text("data").notNull(),
});
