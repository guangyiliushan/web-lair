CREATE TABLE "user_profiles" (
	"user_id" text PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"header_label" text,
	"slug" text NOT NULL,
	"bio" text,
	"avatar_url" text,
	"links" jsonb,
	"email_notifications_enabled" boolean DEFAULT true NOT NULL,
	"profile_public" boolean DEFAULT false NOT NULL,
	"online_status_public" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_profiles_slug_unique" UNIQUE("slug"),
	CONSTRAINT "user_profiles_status_check" CHECK ("user_profiles"."status" in ('active', 'deleted')),
	CONSTRAINT "user_profiles_deleted_at_check" CHECK (("user_profiles"."status" = 'deleted') = ("user_profiles"."deleted_at" is not null)),
	CONSTRAINT "user_profiles_links_is_array_check" CHECK ("user_profiles"."links" is null or jsonb_typeof("user_profiles"."links") = 'array'),
	CONSTRAINT "user_profiles_header_label_check" CHECK ("user_profiles"."header_label" is null or (char_length("user_profiles"."header_label") between 1 and 64 and "user_profiles"."header_label" = btrim("user_profiles"."header_label")))
);
--> statement-breakpoint
CREATE TABLE "ai_agent_conversations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"user_id" text,
	"title" text,
	"summary" text,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ai_agent_memories" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"content" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_agent_messages" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"role" text NOT NULL,
	"content" jsonb NOT NULL,
	"model" text,
	CONSTRAINT "ai_agent_messages_role_check" CHECK ("ai_agent_messages"."role" in ('system', 'user', 'assistant', 'tool'))
);
--> statement-breakpoint
CREATE TABLE "ai_agent_proposals" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"actor_id" text,
	"setting_key" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"args_hash" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "ai_agent_proposals_status_check" CHECK ("ai_agent_proposals"."status" in ('pending', 'confirmed', 'rejected', 'expired'))
);
--> statement-breakpoint
CREATE TABLE "ai_model_pool" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"model" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"monthly_budget" numeric(12, 2) DEFAULT '0' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_providers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"base_url" text,
	"api_key_env" text,
	"models" jsonb,
	"enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "ai_providers_kind_check" CHECK ("ai_providers"."kind" in ('openai-compatible', 'deepl', 'custom'))
);
--> statement-breakpoint
CREATE TABLE "ai_provider_secrets" (
	"provider_id" uuid PRIMARY KEY NOT NULL,
	"ciphertext" text NOT NULL,
	"hint" text NOT NULL,
	"key_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "ai_provider_secrets_key_version_check" CHECK ("ai_provider_secrets"."key_version" > 0),
	CONSTRAINT "ai_provider_secrets_ciphertext_check" CHECK (length("ai_provider_secrets"."ciphertext") > 0),
	CONSTRAINT "ai_provider_secrets_hint_check" CHECK (length("ai_provider_secrets"."hint") > 0)
);
--> statement-breakpoint
CREATE TABLE "ai_usage" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"task" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"requested_model" text,
	"actor_id" text,
	"trigger" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"cost_estimate" numeric(12, 6),
	"related_type" text,
	"related_id" uuid,
	"status" text NOT NULL,
	"duration_ms" integer,
	"audio_seconds" integer,
	CONSTRAINT "ai_usage_task_check" CHECK ("ai_usage"."task" in ('summary', 'translation', 'translation_review', 'comment_review', 'chat', 'assistant', 'editor', 'transcription', 'other')),
	CONSTRAINT "ai_usage_status_check" CHECK ("ai_usage"."status" in ('success', 'failure'))
);
--> statement-breakpoint
CREATE TABLE "transcripts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_id" text,
	"source_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"language" text NOT NULL,
	"text" text NOT NULL,
	"vtt" text NOT NULL,
	"duration_seconds" integer,
	"provider" text NOT NULL,
	"model" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "options" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"value" jsonb
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"description" text,
	"source_lang" text DEFAULT 'zh-cn' NOT NULL,
	"name_i18n" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	CONSTRAINT "categories_source_lang_check" CHECK ("categories"."source_lang" in ('en', 'zh-cn', 'ja')),
	CONSTRAINT "categories_name_i18n_shape_check" CHECK (jsonb_typeof("categories"."name_i18n") = 'object'),
	CONSTRAINT "categories_name_i18n_keys_check" CHECK ("categories"."name_i18n" - array['en', 'zh-cn', 'ja'] = '{}'::jsonb),
	CONSTRAINT "categories_name_i18n_no_source_check" CHECK (not jsonb_exists("categories"."name_i18n", "categories"."source_lang")),
	CONSTRAINT "categories_name_i18n_nonblank_check" CHECK (("categories"."name_i18n"->>'en' is null or length(btrim("categories"."name_i18n"->>'en')) > 0)
				and ("categories"."name_i18n"->>'zh-cn' is null or length(btrim("categories"."name_i18n"->>'zh-cn')) > 0)
				and ("categories"."name_i18n"->>'ja' is null or length(btrim("categories"."name_i18n"->>'ja')) > 0))
);
--> statement-breakpoint
CREATE TABLE "comment_moderation_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"comment_id" uuid NOT NULL,
	"source" text NOT NULL,
	"rule_id" text,
	"model" text,
	"score" numeric,
	"outcome" text NOT NULL,
	"applied" boolean DEFAULT false NOT NULL,
	"detail" jsonb,
	CONSTRAINT "comment_moderation_events_source_check" CHECK ("comment_moderation_events"."source" in ('rule', 'ai')),
	CONSTRAINT "comment_moderation_events_outcome_check" CHECK ("comment_moderation_events"."outcome" in ('allow', 'hold', 'block'))
);
--> statement-breakpoint
CREATE TABLE "comments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"post_id" uuid,
	"note_id" uuid,
	"page_id" uuid,
	"author" text,
	"mail" text,
	"url" text,
	"text" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"parent_comment_id" uuid,
	"root_comment_id" uuid,
	"reply_count" integer DEFAULT 0 NOT NULL,
	"latest_reply_at" timestamp with time zone,
	"is_deleted" boolean DEFAULT false NOT NULL,
	"deleted_at" timestamp with time zone,
	"ip" text,
	"agent" text,
	"pin" boolean DEFAULT false NOT NULL,
	"location" text,
	"is_whisper" boolean DEFAULT false NOT NULL,
	"avatar" text,
	"auth_provider" text,
	"meta" jsonb,
	"reader_id" text,
	"edited_at" timestamp with time zone,
	"anchor" jsonb,
	"is_owner_reply" boolean DEFAULT false NOT NULL,
	"country_code" text,
	"region_code" text,
	CONSTRAINT "comments_ref_exclusive_check" CHECK (num_nonnulls("comments"."post_id", "comments"."note_id", "comments"."page_id") = 1),
	CONSTRAINT "comments_state_check" CHECK ("comments"."state" in ('pending', 'approved', 'rejected')),
	CONSTRAINT "comments_deleted_at_check" CHECK (("comments"."is_deleted") = ("comments"."deleted_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "drafts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"ref_type" text NOT NULL,
	"ref_id" uuid,
	"title" text DEFAULT '' NOT NULL,
	"slug" text,
	"category_id" uuid,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"content" text,
	"content_format" text DEFAULT 'markdown' NOT NULL,
	"summary" text,
	"version" integer DEFAULT 1 NOT NULL,
	"base_version" integer,
	"author" text,
	"topic_id" uuid,
	"mood" text,
	"weather_code" smallint,
	"temperature_c" numeric(4, 1),
	"coordinates" jsonb,
	"location" text,
	"payload" jsonb,
	CONSTRAINT "drafts_ref_type_check" CHECK ("drafts"."ref_type" in ('post', 'page', 'note')),
	CONSTRAINT "drafts_payload_object_check" CHECK ("drafts"."payload" is null or jsonb_typeof("drafts"."payload") = 'object')
);
--> statement-breakpoint
CREATE TABLE "files" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"object_key" text NOT NULL,
	"content_hash" text NOT NULL,
	"file_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"byte_size" bigint NOT NULL,
	"width" integer,
	"height" integer,
	"thumbhash" text,
	"palette" jsonb,
	"status" text DEFAULT 'pending' NOT NULL,
	"detached_at" timestamp with time zone,
	"uploaded_by" text,
	CONSTRAINT "files_status_check" CHECK ("files"."status" in ('pending', 'attached', 'detached'))
);
--> statement-breakpoint
CREATE TABLE "glossary_terms" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"source_lang" text NOT NULL,
	"term" text NOT NULL,
	"target_lang" text NOT NULL,
	"translation" text NOT NULL,
	"note" text,
	"case_sensitive" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"origin" text NOT NULL,
	CONSTRAINT "glossary_terms_source_lang_check" CHECK ("glossary_terms"."source_lang" in ('en', 'zh-cn', 'ja')),
	CONSTRAINT "glossary_terms_target_lang_check" CHECK ("glossary_terms"."target_lang" in ('en', 'zh-cn', 'ja')),
	CONSTRAINT "glossary_terms_origin_check" CHECK ("glossary_terms"."origin" in ('manual', 'captured'))
);
--> statement-breakpoint
CREATE TABLE "link_prechecks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"link_id" uuid NOT NULL,
	"trigger" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"ok" boolean,
	"reach" text,
	"backlink" text,
	"error_kind" text,
	"note" text,
	"actor_id" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"duration_ms" integer,
	CONSTRAINT "link_prechecks_status_check" CHECK ("link_prechecks"."status" in ('running', 'completed', 'stale')),
	CONSTRAINT "link_prechecks_trigger_check" CHECK ("link_prechecks"."trigger" in ('application', 'admin')),
	CONSTRAINT "link_prechecks_finished_check" CHECK (("link_prechecks"."status" = 'running') = ("link_prechecks"."finished_at" is null)),
	CONSTRAINT "link_prechecks_ok_check" CHECK (("link_prechecks"."status" = 'completed') = ("link_prechecks"."ok" is not null))
);
--> statement-breakpoint
CREATE TABLE "links" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"host" text NOT NULL,
	"avatar" text,
	"description" text,
	"email" text,
	"backlink_url" text,
	"backlink_ok" boolean,
	"backlink_checked_at" timestamp with time zone,
	"backlink_missing_streak" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"last_ok_at" timestamp with time zone,
	"fail_streak" integer DEFAULT 0 NOT NULL,
	"last_error_kind" text,
	"lost_since" timestamp with time zone,
	"check_enabled" boolean DEFAULT true NOT NULL,
	"recent_checks" jsonb,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "links_status_check" CHECK ("links"."status" in ('pending', 'approved', 'outdated', 'rejected', 'banned')),
	CONSTRAINT "links_banned_reason_check" CHECK ("links"."status" <> 'banned' or "links"."reason" is not null),
	CONSTRAINT "links_https_check" CHECK ("links"."url" like 'https://%' and ("links"."backlink_url" is null or "links"."backlink_url" like 'https://%')),
	CONSTRAINT "links_lost_since_check" CHECK (("links"."status" = 'outdated') = ("links"."lost_since" is not null)),
	CONSTRAINT "links_backlink_required_check" CHECK ("links"."status" in ('rejected', 'banned') or "links"."backlink_url" is not null),
	CONSTRAINT "links_ring_check" CHECK ("links"."recent_checks" is null or (case when jsonb_typeof("links"."recent_checks") = 'array' then jsonb_array_length("links"."recent_checks") <= 10 else false end)),
	CONSTRAINT "links_streak_check" CHECK ("links"."fail_streak" >= 0 and "links"."backlink_missing_streak" >= 0)
);
--> statement-breakpoint
CREATE TABLE "moments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"type" text NOT NULL,
	"metadata" jsonb,
	"ref_type" text,
	"ref_id" uuid,
	"updated_at" timestamp with time zone,
	"up" integer DEFAULT 0 NOT NULL,
	"down" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "moments_type_check" CHECK ("moments"."type" in ('life', 'tech', 'media', 'other'))
);
--> statement-breakpoint
CREATE TABLE "notes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"lang" text DEFAULT 'en' NOT NULL,
	"translation_group" uuid DEFAULT uuidv7() NOT NULL,
	"translated_from_note_id" uuid,
	"translation_origin" text,
	"nid" integer GENERATED BY DEFAULT AS IDENTITY (sequence name "notes_nid_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"title" text NOT NULL,
	"slug" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"content" text,
	"content_format" text DEFAULT 'markdown' NOT NULL,
	"meta" jsonb,
	"tz" text,
	"published_at" timestamp with time zone,
	"pin_at" timestamp with time zone,
	"mood" text,
	"weather_code" smallint,
	"temperature_c" numeric(4, 1),
	"coordinates" jsonb,
	"location" text,
	"password_hash" text,
	"allow_comment" boolean DEFAULT true NOT NULL,
	"read_count" integer DEFAULT 0 NOT NULL,
	"like_count" integer DEFAULT 0 NOT NULL,
	"topic_id" uuid,
	CONSTRAINT "notes_lang_check" CHECK ("notes"."lang" in ('en', 'zh-cn', 'ja')),
	CONSTRAINT "notes_translation_origin_check" CHECK ("notes"."translation_origin" in ('human', 'ai', 'machine')),
	CONSTRAINT "notes_status_check" CHECK ("notes"."status" in ('draft', 'private', 'scheduled', 'published', 'trash')),
	CONSTRAINT "notes_content_format_check" CHECK ("notes"."content_format" in ('markdown')),
	CONSTRAINT "notes_mood_check" CHECK ("notes"."mood" is null or "notes"."mood" in ('very_bad', 'bad', 'neutral', 'good', 'very_good')),
	CONSTRAINT "notes_weather_code_check" CHECK ("notes"."weather_code" is null or ("notes"."weather_code" between 0 and 99)),
	CONSTRAINT "notes_temperature_c_check" CHECK ("notes"."temperature_c" is null or ("notes"."temperature_c" between -99.9 and 99.9)),
	CONSTRAINT "notes_coordinates_check" CHECK ("notes"."coordinates" is null or (jsonb_typeof("notes"."coordinates") = 'object' and case when jsonb_typeof("notes"."coordinates" -> 'latitude') = 'number' and jsonb_typeof("notes"."coordinates" -> 'longitude') = 'number' then (("notes"."coordinates" ->> 'latitude')::numeric between -90 and 90 and ("notes"."coordinates" ->> 'longitude')::numeric between -180 and 180) else false end))
);
--> statement-breakpoint
CREATE TABLE "pages" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"slug" text NOT NULL,
	"title" jsonb NOT NULL,
	"description" jsonb,
	"icon" text,
	"external_url" text,
	"status" text DEFAULT 'visible' NOT NULL,
	"sort_order" integer DEFAULT 1 NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"content" jsonb,
	"content_format" text NOT NULL,
	CONSTRAINT "pages_status_check" CHECK ("pages"."status" in ('visible', 'hidden')),
	CONSTRAINT "pages_external_url_check" CHECK ("pages"."external_url" is null or "pages"."external_url" ~ '^https?://'),
	CONSTRAINT "pages_title_object_check" CHECK (jsonb_typeof("pages"."title") = 'object'),
	CONSTRAINT "pages_description_object_check" CHECK ("pages"."description" is null or jsonb_typeof("pages"."description") = 'object'),
	CONSTRAINT "pages_content_object_check" CHECK ("pages"."content" is null or jsonb_typeof("pages"."content") = 'object'),
	CONSTRAINT "pages_content_format_check" CHECK ("pages"."content_format" in ('markdown'))
);
--> statement-breakpoint
CREATE TABLE "photo_tags" (
	"photo_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	CONSTRAINT "photo_tags_photo_id_tag_id_pk" PRIMARY KEY("photo_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "photos" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"file_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"title" jsonb,
	"description" jsonb,
	"taken_at" timestamp with time zone,
	"camera_make" text,
	"camera_model" text,
	"lens_model" text,
	"f_number" numeric,
	"focal_length_mm" numeric,
	"exposure_time_s" numeric,
	"iso" integer,
	"latitude" numeric(9, 6),
	"longitude" numeric(9, 6),
	"altitude_m" numeric,
	"exif" jsonb,
	"is_visible" boolean DEFAULT true NOT NULL,
	CONSTRAINT "photos_coords_check" CHECK (("photos"."latitude" is null) = ("photos"."longitude" is null) and ("photos"."latitude" is null or ("photos"."latitude" between -90 and 90 and "photos"."longitude" between -180 and 180))),
	CONSTRAINT "photos_title_shape_check" CHECK ("photos"."title" is null or jsonb_typeof("photos"."title") = 'object'),
	CONSTRAINT "photos_description_shape_check" CHECK ("photos"."description" is null or jsonb_typeof("photos"."description") = 'object')
);
--> statement-breakpoint
CREATE TABLE "post_related_posts" (
	"post_id" uuid NOT NULL,
	"related_post_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "post_related_posts_post_id_related_post_id_pk" PRIMARY KEY("post_id","related_post_id")
);
--> statement-breakpoint
CREATE TABLE "post_revisions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"post_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"title" text NOT NULL,
	"content" text,
	"summary" text,
	"source" text NOT NULL,
	"author" text,
	CONSTRAINT "post_revisions_source_check" CHECK ("post_revisions"."source" in ('publish'))
);
--> statement-breakpoint
CREATE TABLE "posts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"title" text NOT NULL,
	"slug" text NOT NULL,
	"content" text,
	"content_format" text DEFAULT 'markdown' NOT NULL,
	"summary" text,
	"images" jsonb,
	"meta" jsonb,
	"status" text DEFAULT 'draft' NOT NULL,
	"published_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	"lang" text DEFAULT 'en' NOT NULL,
	"translation_group" uuid DEFAULT uuidv7() NOT NULL,
	"translated_from_post_id" uuid,
	"translation_origin" text,
	"writing_origin" text,
	"ai_help" text[],
	"provenance_source" text,
	"provenance_updated_at" timestamp with time zone,
	"provenance_updated_by" text,
	"category_id" uuid NOT NULL,
	"copyright" boolean DEFAULT true NOT NULL,
	"read_count" integer DEFAULT 0 NOT NULL,
	"like_count" integer DEFAULT 0 NOT NULL,
	"pin_at" timestamp with time zone,
	"allow_comment" boolean DEFAULT true NOT NULL,
	CONSTRAINT "posts_status_check" CHECK ("posts"."status" in ('draft', 'scheduled', 'published', 'trash')),
	CONSTRAINT "posts_content_format_check" CHECK ("posts"."content_format" in ('markdown')),
	CONSTRAINT "posts_lang_check" CHECK ("posts"."lang" in ('en', 'zh-cn', 'ja')),
	CONSTRAINT "posts_translation_origin_check" CHECK ("posts"."translation_origin" in ('human', 'ai', 'machine')),
	CONSTRAINT "posts_writing_origin_check" CHECK ("posts"."writing_origin" in ('none', 'assist', 'mostly_ai', 'ai_full')),
	CONSTRAINT "posts_provenance_source_check" CHECK ("posts"."provenance_source" in ('author', 'c2pa', 'import')),
	CONSTRAINT "posts_provenance_source_by_check" CHECK ("posts"."provenance_updated_by" is null or "posts"."provenance_source" is not null)
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"provider" varchar(64) NOT NULL,
	"external_id" varchar(256),
	"full_name" text,
	"project_url" text NOT NULL,
	"preview_url" text,
	"doc_url" text,
	"avatar" text,
	"language" text,
	"stars" integer,
	"pushed_at" timestamp with time zone,
	"archived" boolean DEFAULT false NOT NULL,
	"fork" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"last_synced_at" timestamp with time zone,
	"last_error_kind" text,
	CONSTRAINT "projects_provider_check" CHECK ("projects"."provider" in ('github', 'gitlab', 'gitee', 'bitbucket', 'site', 'other')),
	CONSTRAINT "projects_status_check" CHECK ("projects"."status" in ('pending', 'published', 'hidden', 'rejected')),
	CONSTRAINT "projects_external_id_check" CHECK (("projects"."provider" in ('github', 'gitlab', 'gitee', 'bitbucket')) = ("projects"."external_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "quotes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"content" text NOT NULL,
	"source" text,
	"author" text
);
--> statement-breakpoint
CREATE TABLE "summaries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"post_id" uuid NOT NULL,
	"lang" text NOT NULL,
	"source_hash" text NOT NULL,
	"summary" text NOT NULL,
	"model" text,
	"adopted_at" timestamp with time zone,
	CONSTRAINT "summaries_lang_check" CHECK ("summaries"."lang" in ('en', 'zh-cn', 'ja'))
);
--> statement-breakpoint
CREATE TABLE "post_tags" (
	"post_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	CONSTRAINT "post_tags_post_id_tag_id_pk" PRIMARY KEY("post_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	CONSTRAINT "tags_name_ascii_check" CHECK ("tags"."name" ~ '^[A-Za-z0-9 .,+#&''()/_-]+$'),
	CONSTRAINT "tags_name_shape_check" CHECK (btrim("tags"."name") = "tags"."name" and length("tags"."name") between 1 and 40),
	CONSTRAINT "tags_slug_shape_check" CHECK ("tags"."slug" ~ '^[a-z0-9][a-z0-9._+~-]*$')
);
--> statement-breakpoint
CREATE TABLE "thoughts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"content" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "topics" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"icon" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"source_lang" text DEFAULT 'zh-cn' NOT NULL,
	"name_i18n" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"description_i18n" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "topics_source_lang_check" CHECK ("topics"."source_lang" in ('en', 'zh-cn', 'ja')),
	CONSTRAINT "topics_name_i18n_shape_check" CHECK (jsonb_typeof("topics"."name_i18n") = 'object'),
	CONSTRAINT "topics_name_i18n_keys_check" CHECK ("topics"."name_i18n" - array['en', 'zh-cn', 'ja'] = '{}'::jsonb),
	CONSTRAINT "topics_name_i18n_no_source_check" CHECK (not jsonb_exists("topics"."name_i18n", "topics"."source_lang")),
	CONSTRAINT "topics_name_i18n_nonblank_check" CHECK (("topics"."name_i18n"->>'en' is null or length(btrim("topics"."name_i18n"->>'en')) > 0)
				and ("topics"."name_i18n"->>'zh-cn' is null or length(btrim("topics"."name_i18n"->>'zh-cn')) > 0)
				and ("topics"."name_i18n"->>'ja' is null or length(btrim("topics"."name_i18n"->>'ja')) > 0)),
	CONSTRAINT "topics_description_i18n_shape_check" CHECK (jsonb_typeof("topics"."description_i18n") = 'object'),
	CONSTRAINT "topics_description_i18n_keys_check" CHECK ("topics"."description_i18n" - array['en', 'zh-cn', 'ja'] = '{}'::jsonb),
	CONSTRAINT "topics_description_i18n_no_source_check" CHECK (not jsonb_exists("topics"."description_i18n", "topics"."source_lang")),
	CONSTRAINT "topics_description_i18n_nonblank_check" CHECK (("topics"."description_i18n"->>'en' is null or length(btrim("topics"."description_i18n"->>'en')) > 0)
				and ("topics"."description_i18n"->>'zh-cn' is null or length(btrim("topics"."description_i18n"->>'zh-cn')) > 0)
				and ("topics"."description_i18n"->>'ja' is null or length(btrim("topics"."description_i18n"->>'ja')) > 0))
);
--> statement-breakpoint
CREATE TABLE "translations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"source_post_id" uuid,
	"source_note_id" uuid,
	"target_lang" text NOT NULL,
	"title" text NOT NULL,
	"content" text,
	"summary" text,
	"content_format" text DEFAULT 'markdown' NOT NULL,
	"origin" text NOT NULL,
	"model" text,
	"source_hash" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"score" numeric,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"requested_by" text,
	"target_post_id" uuid,
	"target_note_id" uuid,
	"error" text,
	"overwrite_target" boolean DEFAULT false NOT NULL,
	"runs" integer DEFAULT 0 NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone,
	"heartbeat_at" timestamp with time zone,
	"stage" text,
	"waiting_reason" text,
	"cancel_requested" boolean DEFAULT false NOT NULL,
	"progress" jsonb,
	CONSTRAINT "translations_source_arc_check" CHECK (num_nonnulls("translations"."source_post_id", "translations"."source_note_id") = 1),
	CONSTRAINT "translations_target_arc_check" CHECK (num_nonnulls("translations"."target_post_id", "translations"."target_note_id") <= 1),
	CONSTRAINT "translations_target_lang_check" CHECK ("translations"."target_lang" in ('en', 'zh-cn', 'ja')),
	CONSTRAINT "translations_origin_check" CHECK ("translations"."origin" in ('human', 'ai', 'machine')),
	CONSTRAINT "translations_status_check" CHECK ("translations"."status" in ('draft', 'accepted', 'discarded'))
);
--> statement-breakpoint
CREATE TABLE "home_hero" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"title" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"subtitle_prefix" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"subtitle_highlight" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"description" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"welcome" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "home_hero_singleton_check" CHECK ("home_hero"."id" = 1),
	CONSTRAINT "home_hero_title_object_check" CHECK (jsonb_typeof("home_hero"."title") = 'object'),
	CONSTRAINT "home_hero_subtitle_prefix_object_check" CHECK (jsonb_typeof("home_hero"."subtitle_prefix") = 'object'),
	CONSTRAINT "home_hero_subtitle_highlight_object_check" CHECK (jsonb_typeof("home_hero"."subtitle_highlight") = 'object'),
	CONSTRAINT "home_hero_description_object_check" CHECK (jsonb_typeof("home_hero"."description") = 'object'),
	CONSTRAINT "home_hero_welcome_object_check" CHECK (jsonb_typeof("home_hero"."welcome") = 'object')
);
--> statement-breakpoint
CREATE TABLE "site_identity" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"owner_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "site_identity_singleton_check" CHECK ("site_identity"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "activities" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"event" text NOT NULL,
	"actor_id" text,
	"ref_type" text,
	"ref_id" uuid,
	"payload" jsonb,
	CONSTRAINT "activities_event_check" CHECK ("activities"."event" ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$'),
	CONSTRAINT "activities_ref_type_check" CHECK ("activities"."ref_type" is null or "activities"."ref_type" in ('post','note','page','comment','link','project','photo','file','settings','ai','user','member','job','schedule')),
	CONSTRAINT "activities_ref_pair_check" CHECK (("activities"."ref_type" is null) = ("activities"."ref_id" is null))
);
--> statement-breakpoint
CREATE TABLE "email_suppressions" (
	"email_hash" text PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"source" text DEFAULT '' NOT NULL,
	"key_version" smallint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_suppressions_reason_check" CHECK ("email_suppressions"."reason" in ('unsubscribed', 'bounced', 'complained')),
	CONSTRAINT "email_suppressions_key_version_check" CHECK ("email_suppressions"."key_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "enrichment_captures" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"provider" text NOT NULL,
	"source_url" text NOT NULL,
	"object_key" text NOT NULL,
	"byte_size" integer NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"thumbhash" text,
	"palette" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_accessed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "file_references" (
	"file_id" uuid NOT NULL,
	"ref_type" text NOT NULL,
	"ref_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_references_file_id_ref_type_ref_id_pk" PRIMARY KEY("file_id","ref_type","ref_id"),
	CONSTRAINT "file_references_ref_type_check" CHECK ("file_references"."ref_type" in ('post', 'note', 'page', 'comment', 'draft'))
);
--> statement-breakpoint
CREATE TABLE "job_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"job" text NOT NULL,
	"trigger" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"source_hash" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"result" jsonb,
	"error" text,
	CONSTRAINT "job_runs_trigger_check" CHECK ("job_runs"."trigger" in ('schedule', 'manual', 'event', 'cli')),
	CONSTRAINT "job_runs_status_check" CHECK ("job_runs"."status" in ('queued', 'running', 'succeeded', 'failed', 'skipped'))
);
--> statement-breakpoint
CREATE TABLE "job_schedules" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"job" text NOT NULL,
	"cron_expr" text NOT NULL,
	"tz" text DEFAULT 'UTC' NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"last_due_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "job_scripts" (
	"name" text PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"content_hash" text NOT NULL,
	"builtin_hash" text,
	"forked_at" timestamp with time zone,
	"dismissed_hashes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"timeout_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_scripts_name_check" CHECK ("job_scripts"."name" ~ '^[a-z0-9][a-z0-9.-]*$' and octet_length("job_scripts"."name") <= 64),
	CONSTRAINT "job_scripts_code_size_check" CHECK (octet_length("job_scripts"."code") <= 262144),
	CONSTRAINT "job_scripts_content_hash_check" CHECK ("job_scripts"."content_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "job_scripts_builtin_hash_check" CHECK ("job_scripts"."builtin_hash" is null or "job_scripts"."builtin_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "job_scripts_dismissed_shape_check" CHECK (jsonb_typeof("job_scripts"."dismissed_hashes") = 'array'),
	CONSTRAINT "job_scripts_timeout_check" CHECK ("job_scripts"."timeout_ms" is null or ("job_scripts"."timeout_ms" >= 5000 and "job_scripts"."timeout_ms" <= 3600000))
);
--> statement-breakpoint
CREATE TABLE "notification_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"event_type" text NOT NULL,
	"event_key" text NOT NULL,
	"channel" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"response_code" integer,
	"error" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "notification_deliveries_channel_check" CHECK ("notification_deliveries"."channel" in ('email', 'bark')),
	CONSTRAINT "notification_deliveries_status_check" CHECK ("notification_deliveries"."status" in ('queued', 'sent', 'failed')),
	CONSTRAINT "notification_deliveries_attempts_check" CHECK ("notification_deliveries"."attempts" >= 0),
	CONSTRAINT "notification_deliveries_event_type_check" CHECK ("notification_deliveries"."event_type" ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
	CONSTRAINT "notification_deliveries_event_key_check" CHECK (length("notification_deliveries"."event_key") between 1 and 200 and "notification_deliveries"."event_key" !~ '\s')
);
--> statement-breakpoint
CREATE TABLE "slug_trackers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"slug" text NOT NULL,
	"type" text NOT NULL,
	"lang" text DEFAULT 'en' NOT NULL,
	"target_id" uuid NOT NULL,
	CONSTRAINT "slug_trackers_type_check" CHECK ("slug_trackers"."type" in ('post', 'tag', 'note', 'photo'))
);
--> statement-breakpoint
CREATE TABLE "storage_secrets" (
	"id" text PRIMARY KEY NOT NULL,
	"access_key_ciphertext" text NOT NULL,
	"access_key_hint" text NOT NULL,
	"access_key_key_version" integer NOT NULL,
	"secret_ciphertext" text NOT NULL,
	"secret_hint" text NOT NULL,
	"secret_key_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "storage_secrets_id_check" CHECK ("storage_secrets"."id" = 's3'),
	CONSTRAINT "storage_secrets_access_key_version_check" CHECK ("storage_secrets"."access_key_key_version" > 0),
	CONSTRAINT "storage_secrets_secret_key_version_check" CHECK ("storage_secrets"."secret_key_version" > 0),
	CONSTRAINT "storage_secrets_ciphertext_check" CHECK (length("storage_secrets"."access_key_ciphertext") > 0 and length("storage_secrets"."secret_ciphertext") > 0),
	CONSTRAINT "storage_secrets_hint_check" CHECK (length("storage_secrets"."access_key_hint") > 0 and length("storage_secrets"."secret_hint") > 0)
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"email" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"lang" text DEFAULT 'en' NOT NULL,
	"source" text,
	"consent_version" text,
	"token_nonce" text NOT NULL,
	"token_hash" text NOT NULL,
	"verified_at" timestamp with time zone,
	"unsubscribed_at" timestamp with time zone,
	CONSTRAINT "subscriptions_token_nonce_len_check" CHECK (char_length("subscriptions"."token_nonce") = 43),
	CONSTRAINT "subscriptions_status_check" CHECK ("subscriptions"."status" in ('pending', 'subscribed', 'unsubscribed')),
	CONSTRAINT "subscriptions_lang_check" CHECK ("subscriptions"."lang" in ('en', 'zh-cn', 'ja')),
	CONSTRAINT "subscriptions_verified_at_check" CHECK (("subscriptions"."status" = 'pending') = ("subscriptions"."verified_at" is null)),
	CONSTRAINT "subscriptions_unsubscribed_at_check" CHECK ("subscriptions"."status" <> 'unsubscribed' or "subscriptions"."unsubscribed_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"webhook_id" uuid NOT NULL,
	"event" text NOT NULL,
	"payload" jsonb,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"response_code" integer,
	"error" text,
	"delivered_at" timestamp with time zone,
	CONSTRAINT "webhook_deliveries_status_check" CHECK ("webhook_deliveries"."status" in ('queued', 'succeeded', 'failed')),
	CONSTRAINT "webhook_deliveries_attempt_count_check" CHECK ("webhook_deliveries"."attempt_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "webhooks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"payload_url" text NOT NULL,
	"events" text[] NOT NULL,
	"secret" text,
	"is_enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "webhooks_payload_url_check" CHECK ("webhooks"."payload_url" ~ '^https?://')
);
--> statement-breakpoint
CREATE TABLE "webhook_secrets" (
	"webhook_id" uuid PRIMARY KEY NOT NULL,
	"ciphertext" text NOT NULL,
	"hint" text NOT NULL,
	"key_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"previous_ciphertext" text,
	"previous_key_version" integer,
	"previous_expires_at" timestamp with time zone,
	"updated_by" text,
	CONSTRAINT "webhook_secrets_key_version_check" CHECK ("webhook_secrets"."key_version" > 0),
	CONSTRAINT "webhook_secrets_ciphertext_check" CHECK (length("webhook_secrets"."ciphertext") > 0),
	CONSTRAINT "webhook_secrets_hint_check" CHECK (length("webhook_secrets"."hint") > 0),
	CONSTRAINT "webhook_secrets_previous_pair_check" CHECK (("webhook_secrets"."previous_ciphertext" is null) = ("webhook_secrets"."previous_expires_at" is null) and ("webhook_secrets"."previous_ciphertext" is null) = ("webhook_secrets"."previous_key_version" is null)),
	CONSTRAINT "webhook_secrets_previous_key_version_check" CHECK ("webhook_secrets"."previous_key_version" is null or "webhook_secrets"."previous_key_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp,
	"refresh_token_expires_at" timestamp,
	"scope" text,
	"password" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invitation" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"email" text NOT NULL,
	"role" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"inviter_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"created_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"logo" text,
	"created_at" timestamp NOT NULL,
	"metadata" text,
	CONSTRAINT "organization_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "passkey" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"public_key" text NOT NULL,
	"user_id" text NOT NULL,
	"credential_id" text NOT NULL,
	"counter" integer NOT NULL,
	"device_type" text NOT NULL,
	"backed_up" boolean NOT NULL,
	"transports" text,
	"created_at" timestamp,
	"aaguid" text
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	"impersonated_by" text,
	"active_organization_id" text,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "two_factor" (
	"id" text PRIMARY KEY NOT NULL,
	"secret" text NOT NULL,
	"backup_codes" text NOT NULL,
	"user_id" text NOT NULL,
	"verified" boolean DEFAULT true,
	"failed_verification_count" integer DEFAULT 0,
	"locked_until" timestamp
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"role" text,
	"banned" boolean DEFAULT false,
	"ban_reason" text,
	"ban_expires" timestamp,
	"two_factor_enabled" boolean DEFAULT false,
	"default_lang" text,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_profiles" ADD CONSTRAINT "user_profiles_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_agent_conversations" ADD CONSTRAINT "ai_agent_conversations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_agent_messages" ADD CONSTRAINT "ai_agent_messages_conversation_id_ai_agent_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."ai_agent_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_agent_proposals" ADD CONSTRAINT "ai_agent_proposals_conversation_id_ai_agent_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."ai_agent_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_agent_proposals" ADD CONSTRAINT "ai_agent_proposals_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_provider_secrets" ADD CONSTRAINT "ai_provider_secrets_provider_id_ai_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."ai_providers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_provider_secrets" ADD CONSTRAINT "ai_provider_secrets_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcripts" ADD CONSTRAINT "transcripts_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_moderation_events" ADD CONSTRAINT "comment_moderation_events_comment_id_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_reviewed_by_user_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_parent_comment_id_comments_id_fk" FOREIGN KEY ("parent_comment_id") REFERENCES "public"."comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_root_comment_id_comments_id_fk" FOREIGN KEY ("root_comment_id") REFERENCES "public"."comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_reader_id_user_id_fk" FOREIGN KEY ("reader_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_author_user_id_fk" FOREIGN KEY ("author") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_uploaded_by_user_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_prechecks" ADD CONSTRAINT "link_prechecks_link_id_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_prechecks" ADD CONSTRAINT "link_prechecks_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_reviewed_by_user_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_translated_from_note_id_notes_id_fk" FOREIGN KEY ("translated_from_note_id") REFERENCES "public"."notes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_tags" ADD CONSTRAINT "photo_tags_photo_id_photos_id_fk" FOREIGN KEY ("photo_id") REFERENCES "public"."photos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_tags" ADD CONSTRAINT "photo_tags_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photos" ADD CONSTRAINT "photos_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_related_posts" ADD CONSTRAINT "post_related_posts_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_related_posts" ADD CONSTRAINT "post_related_posts_related_post_id_posts_id_fk" FOREIGN KEY ("related_post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_revisions" ADD CONSTRAINT "post_revisions_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_revisions" ADD CONSTRAINT "post_revisions_author_user_id_fk" FOREIGN KEY ("author") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_translated_from_post_id_posts_id_fk" FOREIGN KEY ("translated_from_post_id") REFERENCES "public"."posts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_provenance_updated_by_user_id_fk" FOREIGN KEY ("provenance_updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "summaries" ADD CONSTRAINT "summaries_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_tags" ADD CONSTRAINT "post_tags_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_tags" ADD CONSTRAINT "post_tags_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "translations" ADD CONSTRAINT "translations_source_post_id_posts_id_fk" FOREIGN KEY ("source_post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "translations" ADD CONSTRAINT "translations_source_note_id_notes_id_fk" FOREIGN KEY ("source_note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "translations" ADD CONSTRAINT "translations_reviewed_by_user_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "translations" ADD CONSTRAINT "translations_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "translations" ADD CONSTRAINT "translations_target_post_id_posts_id_fk" FOREIGN KEY ("target_post_id") REFERENCES "public"."posts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "translations" ADD CONSTRAINT "translations_target_note_id_notes_id_fk" FOREIGN KEY ("target_note_id") REFERENCES "public"."notes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_hero" ADD CONSTRAINT "home_hero_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_identity" ADD CONSTRAINT "site_identity_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_identity" ADD CONSTRAINT "site_identity_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_references" ADD CONSTRAINT "file_references_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_secrets" ADD CONSTRAINT "storage_secrets_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_webhook_id_webhooks_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."webhooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_secrets" ADD CONSTRAINT "webhook_secrets_webhook_id_webhooks_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."webhooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_secrets" ADD CONSTRAINT "webhook_secrets_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_inviter_id_user_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "passkey" ADD CONSTRAINT "passkey_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "two_factor" ADD CONSTRAINT "two_factor_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_agent_conversations_user_idx" ON "ai_agent_conversations" USING btree ("user_id") WHERE "ai_agent_conversations"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_agent_messages_seq_uniq" ON "ai_agent_messages" USING btree ("conversation_id","seq");--> statement-breakpoint
CREATE INDEX "ai_agent_proposals_conversation_idx" ON "ai_agent_proposals" USING btree ("conversation_id","status");--> statement-breakpoint
CREATE INDEX "ai_agent_proposals_actor_idx" ON "ai_agent_proposals" USING btree ("actor_id") WHERE "ai_agent_proposals"."actor_id" is not null;--> statement-breakpoint
CREATE INDEX "ai_agent_proposals_expiry_idx" ON "ai_agent_proposals" USING btree ("expires_at") WHERE "ai_agent_proposals"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "ai_model_pool_model_uniq" ON "ai_model_pool" USING btree ("model");--> statement-breakpoint
CREATE INDEX "ai_model_pool_order_idx" ON "ai_model_pool" USING btree ("position");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_providers_name_uniq" ON "ai_providers" USING btree ("name");--> statement-breakpoint
CREATE INDEX "ai_usage_created_idx" ON "ai_usage" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "ai_usage_task_idx" ON "ai_usage" USING btree ("task","created_at");--> statement-breakpoint
CREATE INDEX "ai_usage_provider_idx" ON "ai_usage" USING btree ("provider","created_at");--> statement-breakpoint
CREATE INDEX "ai_usage_actor_idx" ON "ai_usage" USING btree ("actor_id","created_at") WHERE "ai_usage"."actor_id" is not null;--> statement-breakpoint
CREATE INDEX "ai_usage_related_idx" ON "ai_usage" USING btree ("related_type","related_id","created_at") WHERE "ai_usage"."related_id" is not null;--> statement-breakpoint
CREATE INDEX "transcripts_created_idx" ON "transcripts" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "transcripts_actor_idx" ON "transcripts" USING btree ("actor_id") WHERE "transcripts"."actor_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "options_name_uniq" ON "options" USING btree ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_name_uniq" ON "categories" USING btree ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_slug_uniq" ON "categories" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_default_uniq" ON "categories" USING btree ("is_default") WHERE "categories"."is_default";--> statement-breakpoint
CREATE INDEX "categories_sort_order_idx" ON "categories" USING btree ("sort_order");--> statement-breakpoint
CREATE INDEX "comment_moderation_events_comment_idx" ON "comment_moderation_events" USING btree ("comment_id");--> statement-breakpoint
CREATE INDEX "comments_post_thread_idx" ON "comments" USING btree ("post_id","parent_comment_id","pin","created_at") WHERE "comments"."post_id" is not null;--> statement-breakpoint
CREATE INDEX "comments_root_idx" ON "comments" USING btree ("root_comment_id","created_at");--> statement-breakpoint
CREATE INDEX "comments_reader_idx" ON "comments" USING btree ("reader_id");--> statement-breakpoint
CREATE INDEX "comments_parent_idx" ON "comments" USING btree ("parent_comment_id") WHERE "comments"."parent_comment_id" is not null;--> statement-breakpoint
CREATE INDEX "comments_note_idx" ON "comments" USING btree ("note_id") WHERE "comments"."note_id" is not null;--> statement-breakpoint
CREATE INDEX "comments_note_thread_idx" ON "comments" USING btree ("note_id","parent_comment_id","pin","created_at") WHERE "comments"."note_id" is not null;--> statement-breakpoint
CREATE INDEX "comments_page_idx" ON "comments" USING btree ("page_id") WHERE "comments"."page_id" is not null;--> statement-breakpoint
CREATE INDEX "comments_page_thread_idx" ON "comments" USING btree ("page_id","parent_comment_id","pin","created_at") WHERE "comments"."page_id" is not null;--> statement-breakpoint
CREATE INDEX "comments_reviewed_by_idx" ON "comments" USING btree ("reviewed_by") WHERE "comments"."reviewed_by" is not null;--> statement-breakpoint
CREATE INDEX "comments_review_idx" ON "comments" USING btree ("state","created_at") WHERE "comments"."state" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "drafts_ref_uniq" ON "drafts" USING btree ("ref_type","ref_id") WHERE "drafts"."ref_id" is not null;--> statement-breakpoint
CREATE INDEX "drafts_updated_at_idx" ON "drafts" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "drafts_author_idx" ON "drafts" USING btree ("author") WHERE "drafts"."author" is not null;--> statement-breakpoint
CREATE INDEX "drafts_category_idx" ON "drafts" USING btree ("category_id") WHERE "drafts"."category_id" is not null;--> statement-breakpoint
CREATE INDEX "drafts_topic_idx" ON "drafts" USING btree ("topic_id") WHERE "drafts"."topic_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "files_object_key_uniq" ON "files" USING btree ("object_key");--> statement-breakpoint
CREATE UNIQUE INDEX "files_content_hash_uniq" ON "files" USING btree ("content_hash");--> statement-breakpoint
CREATE INDEX "files_status_created_idx" ON "files" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "files_uploaded_by_idx" ON "files" USING btree ("uploaded_by") WHERE "files"."uploaded_by" is not null;--> statement-breakpoint
CREATE INDEX "files_status_detached_idx" ON "files" USING btree ("status","detached_at");--> statement-breakpoint
CREATE UNIQUE INDEX "glossary_terms_uniq" ON "glossary_terms" USING btree ("source_lang","term","target_lang");--> statement-breakpoint
CREATE INDEX "glossary_terms_lookup_idx" ON "glossary_terms" USING btree ("source_lang","target_lang","enabled");--> statement-breakpoint
CREATE INDEX "link_prechecks_latest_idx" ON "link_prechecks" USING btree ("link_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "link_prechecks_running_uniq" ON "link_prechecks" USING btree ("link_id") WHERE "link_prechecks"."status" = 'running';--> statement-breakpoint
CREATE INDEX "link_prechecks_actor_idx" ON "link_prechecks" USING btree ("actor_id") WHERE "link_prechecks"."actor_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "links_name_uniq" ON "links" USING btree ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "links_url_uniq" ON "links" USING btree ("url");--> statement-breakpoint
CREATE INDEX "links_host_idx" ON "links" USING btree ("host");--> statement-breakpoint
CREATE INDEX "links_status_idx" ON "links" USING btree ("status","sort_order");--> statement-breakpoint
CREATE INDEX "links_review_idx" ON "links" USING btree ("created_at") WHERE "links"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "links_due_idx" ON "links" USING btree ("last_checked_at") WHERE "links"."status" in ('approved', 'outdated');--> statement-breakpoint
CREATE INDEX "links_reviewed_by_idx" ON "links" USING btree ("reviewed_by") WHERE "links"."reviewed_by" is not null;--> statement-breakpoint
CREATE INDEX "moments_ref_idx" ON "moments" USING btree ("ref_type","ref_id");--> statement-breakpoint
CREATE INDEX "moments_created_at_idx" ON "moments" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "moments_type_created_idx" ON "moments" USING btree ("type","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "notes_nid_uniq" ON "notes" USING btree ("nid") WHERE "notes"."translated_from_note_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "notes_lang_slug_uniq" ON "notes" USING btree ("lang","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "notes_translation_group_lang_uniq" ON "notes" USING btree ("translation_group","lang");--> statement-breakpoint
CREATE UNIQUE INDEX "notes_group_source_uniq" ON "notes" USING btree ("translation_group") WHERE "notes"."translated_from_note_id" is null;--> statement-breakpoint
CREATE INDEX "notes_translated_from_idx" ON "notes" USING btree ("translated_from_note_id") WHERE "notes"."translated_from_note_id" is not null;--> statement-breakpoint
CREATE INDEX "notes_status_pin_published_idx" ON "notes" USING btree ("status","pin_at" DESC NULLS LAST,"published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "notes_topic_status_published_idx" ON "notes" USING btree ("topic_id","status","pin_at" DESC NULLS LAST,"published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "notes_updated_at_idx" ON "notes" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "notes_created_at_idx" ON "notes" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "pages_slug_uniq" ON "pages" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "pages_sort_order_idx" ON "pages" USING btree ("sort_order");--> statement-breakpoint
CREATE INDEX "photo_tags_tag_idx" ON "photo_tags" USING btree ("tag_id","photo_id");--> statement-breakpoint
CREATE UNIQUE INDEX "photos_slug_uniq" ON "photos" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "photos_file_id_uniq" ON "photos" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "photos_visible_taken_idx" ON "photos" USING btree ("is_visible","taken_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "post_related_posts_related_idx" ON "post_related_posts" USING btree ("related_post_id");--> statement-breakpoint
CREATE UNIQUE INDEX "post_revisions_post_version_uniq" ON "post_revisions" USING btree ("post_id","version");--> statement-breakpoint
CREATE INDEX "post_revisions_author_idx" ON "post_revisions" USING btree ("author") WHERE "post_revisions"."author" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "posts_lang_slug_uniq" ON "posts" USING btree ("lang","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "posts_translation_group_lang_uniq" ON "posts" USING btree ("translation_group","lang");--> statement-breakpoint
CREATE INDEX "posts_updated_at_idx" ON "posts" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "posts_created_at_idx" ON "posts" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "posts_category_id_idx" ON "posts" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "posts_status_pin_published_idx" ON "posts" USING btree ("lang","status","pin_at" DESC NULLS LAST,"published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "posts_category_status_published_idx" ON "posts" USING btree ("category_id","lang","status","pin_at" DESC NULLS LAST,"published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "posts_translated_from_idx" ON "posts" USING btree ("translated_from_post_id") WHERE "posts"."translated_from_post_id" is not null;--> statement-breakpoint
CREATE INDEX "posts_provenance_updated_by_idx" ON "posts" USING btree ("provenance_updated_by") WHERE "posts"."provenance_updated_by" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "posts_group_source_uniq" ON "posts" USING btree ("translation_group") WHERE "posts"."translated_from_post_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "projects_extid_uniq" ON "projects" USING btree ("provider","external_id") WHERE "projects"."external_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "projects_url_uniq" ON "projects" USING btree ("provider","project_url") WHERE "projects"."external_id" is null;--> statement-breakpoint
CREATE INDEX "projects_status_sort_idx" ON "projects" USING btree ("status","sort_order");--> statement-breakpoint
CREATE INDEX "projects_review_idx" ON "projects" USING btree ("created_at") WHERE "projects"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "quotes_created_at_idx" ON "quotes" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "summaries_post_lang_hash_uniq" ON "summaries" USING btree ("post_id","lang","source_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "summaries_adopted_uniq" ON "summaries" USING btree ("post_id","lang") WHERE "summaries"."adopted_at" is not null;--> statement-breakpoint
CREATE INDEX "post_tags_tag_idx" ON "post_tags" USING btree ("tag_id","post_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tags_slug_uniq" ON "tags" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "thoughts_created_at_idx" ON "thoughts" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "topics_name_uniq" ON "topics" USING btree ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "topics_slug_uniq" ON "topics" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "translations_draft_post_uniq" ON "translations" USING btree ("source_post_id","target_lang") WHERE "translations"."status" = 'draft' and "translations"."source_post_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "translations_draft_note_uniq" ON "translations" USING btree ("source_note_id","target_lang") WHERE "translations"."status" = 'draft' and "translations"."source_note_id" is not null;--> statement-breakpoint
CREATE INDEX "translations_source_post_idx" ON "translations" USING btree ("source_post_id") WHERE "translations"."source_post_id" is not null;--> statement-breakpoint
CREATE INDEX "translations_source_note_idx" ON "translations" USING btree ("source_note_id") WHERE "translations"."source_note_id" is not null;--> statement-breakpoint
CREATE INDEX "translations_target_post_idx" ON "translations" USING btree ("target_post_id") WHERE "translations"."target_post_id" is not null;--> statement-breakpoint
CREATE INDEX "translations_target_note_idx" ON "translations" USING btree ("target_note_id") WHERE "translations"."target_note_id" is not null;--> statement-breakpoint
CREATE INDEX "translations_reviewed_by_idx" ON "translations" USING btree ("reviewed_by") WHERE "translations"."reviewed_by" is not null;--> statement-breakpoint
CREATE INDEX "translations_requested_by_idx" ON "translations" USING btree ("requested_by") WHERE "translations"."requested_by" is not null;--> statement-breakpoint
CREATE INDEX "site_identity_owner_user_id_idx" ON "site_identity" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "activities_created_at_idx" ON "activities" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "activities_event_created_idx" ON "activities" USING btree ("event","created_at");--> statement-breakpoint
CREATE INDEX "activities_ref_created_idx" ON "activities" USING btree ("ref_type","ref_id","created_at") WHERE "activities"."ref_id" is not null;--> statement-breakpoint
CREATE INDEX "activities_actor_idx" ON "activities" USING btree ("actor_id") WHERE "activities"."actor_id" is not null;--> statement-breakpoint
CREATE INDEX "enrichment_captures_lru_idx" ON "enrichment_captures" USING btree ("last_accessed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "enrichment_captures_source_uniq" ON "enrichment_captures" USING btree ("provider","source_url");--> statement-breakpoint
CREATE INDEX "file_references_ref_idx" ON "file_references" USING btree ("ref_type","ref_id");--> statement-breakpoint
CREATE INDEX "job_runs_job_started_at_idx" ON "job_runs" USING btree ("job","started_at");--> statement-breakpoint
CREATE INDEX "job_runs_status_created_at_idx" ON "job_runs" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "job_runs_job_queued_uniq" ON "job_runs" USING btree ("job") WHERE "job_runs"."status" = 'queued';--> statement-breakpoint
CREATE UNIQUE INDEX "job_schedules_job_cron_expr_uniq" ON "job_schedules" USING btree ("job","cron_expr");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_deliveries_event_channel_uniq" ON "notification_deliveries" USING btree ("event_type","event_key","channel");--> statement-breakpoint
CREATE INDEX "notification_deliveries_due_idx" ON "notification_deliveries" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "notification_deliveries_created_at_idx" ON "notification_deliveries" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "slug_trackers_type_lang_slug_idx" ON "slug_trackers" USING btree ("type","lang","slug");--> statement-breakpoint
CREATE INDEX "slug_trackers_type_target_idx" ON "slug_trackers" USING btree ("type","target_id");--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_email_uniq" ON "subscriptions" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_token_nonce_uniq" ON "subscriptions" USING btree ("token_nonce");--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_token_hash_uniq" ON "subscriptions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_status_created_at_idx" ON "webhook_deliveries" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_webhook_id_created_at_idx" ON "webhook_deliveries" USING btree ("webhook_id","created_at");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_due_idx" ON "webhook_deliveries" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "account_userId_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "invitation_organizationId_idx" ON "invitation" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "invitation_email_idx" ON "invitation" USING btree ("email");--> statement-breakpoint
CREATE INDEX "member_organizationId_idx" ON "member" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "member_userId_idx" ON "member" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "passkey_userId_idx" ON "passkey" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "passkey_credentialID_idx" ON "passkey" USING btree ("credential_id");--> statement-breakpoint
CREATE INDEX "session_userId_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "twoFactor_secret_idx" ON "two_factor" USING btree ("secret");--> statement-breakpoint
CREATE INDEX "twoFactor_userId_idx" ON "two_factor" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier");