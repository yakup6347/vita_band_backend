-- MySQL dump 10.13  Distrib 9.4.0, for macos15.4 (arm64)
--
-- Host: localhost    Database: ulgen_migration_test_20261202_132254
-- ------------------------------------------------------
-- Server version	9.4.0

/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS */;
/*!40101 SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION */;
/*!50503 SET NAMES utf8mb4 */;
/*!40103 SET @OLD_TIME_ZONE=@@TIME_ZONE */;
/*!40103 SET TIME_ZONE='+00:00' */;
/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;
/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;
/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;
/*!40111 SET @OLD_SQL_NOTES=@@SQL_NOTES, SQL_NOTES=0 */;

--
-- Table structure for table `access_permissions`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `access_permissions` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `owner_id` bigint unsigned NOT NULL,
  `viewer_id` bigint unsigned NOT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'pending',
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  `accepted_at` datetime(3) DEFAULT NULL,
  `revoked_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_access_owner_viewer` (`owner_id`,`viewer_id`),
  KEY `idx_access_viewer_status` (`viewer_id`,`status`),
  CONSTRAINT `fk_access_owner` FOREIGN KEY (`owner_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_access_viewer` FOREIGN KEY (`viewer_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_access_different_users` CHECK ((`owner_id` <> `viewer_id`)),
  CONSTRAINT `chk_access_status` CHECK ((`status` in (_utf8mb4'pending',_utf8mb4'accepted',_utf8mb4'rejected',_utf8mb4'revoked')))
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `contacts`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `contacts` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `linked_user_id` bigint unsigned DEFAULT NULL,
  `full_name` varchar(150) NOT NULL,
  `phone_number` varchar(32) DEFAULT NULL,
  `priority` smallint unsigned NOT NULL DEFAULT '1',
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `phone_verified_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_contacts_linked_user` (`user_id`,`linked_user_id`),
  UNIQUE KEY `uq_contacts_phone` (`user_id`,`phone_number`),
  KEY `fk_contacts_linked_user` (`linked_user_id`),
  KEY `idx_contacts_owner_priority` (`user_id`,`priority`,`id`),
  CONSTRAINT `fk_contacts_linked_user` FOREIGN KEY (`linked_user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_contacts_owner` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_contacts_active` CHECK ((`is_active` in (0,1))),
  CONSTRAINT `chk_contacts_destination` CHECK (((`linked_user_id` is not null) or (`phone_number` is not null))),
  CONSTRAINT `chk_contacts_not_self` CHECK (((`linked_user_id` is null) or (`linked_user_id` <> `user_id`))),
  CONSTRAINT `chk_contacts_phone_nonempty` CHECK (((`phone_number` is null) or (char_length(trim(`phone_number`)) > 0))),
  CONSTRAINT `chk_contacts_phone_verification` CHECK (((`phone_verified_at` is null) or (`phone_number` is not null))),
  CONSTRAINT `chk_contacts_priority` CHECK ((`priority` > 0))
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `devices`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `devices` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `device_code` varchar(64) NOT NULL,
  `name` varchar(100) NOT NULL,
  `device_key_hash` varchar(255) DEFAULT NULL,
  `battery_level` tinyint unsigned DEFAULT NULL,
  `firmware_version` varchar(50) DEFAULT NULL,
  `last_seen_at` datetime DEFAULT NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT '0',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_devices_code` (`device_code`),
  UNIQUE KEY `uq_devices_id_user` (`id`,`user_id`),
  KEY `fk_devices_user` (`user_id`),
  CONSTRAINT `fk_devices_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_devices_battery` CHECK ((`battery_level` between 0 and 100)),
  CONSTRAINT `chk_devices_is_active` CHECK ((`is_active` in (0,1)))
) ENGINE=InnoDB AUTO_INCREMENT=3 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `events`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `events` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `device_id` bigint unsigned NOT NULL,
  `measurement_id` bigint unsigned DEFAULT NULL,
  `event_key` varchar(64) NOT NULL,
  `event_type` varchar(32) NOT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'pending',
  `detected_at` datetime(3) NOT NULL,
  `countdown_seconds` smallint unsigned NOT NULL,
  `deadline_at` datetime(3) NOT NULL,
  `resolved_at` datetime(3) DEFAULT NULL,
  `resolution_reason` varchar(255) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_events_device_key` (`device_id`,`event_key`),
  KEY `fk_events_measurement` (`measurement_id`),
  KEY `idx_events_user_time` (`user_id`,`detected_at`),
  KEY `idx_events_status_deadline` (`status`,`deadline_at`),
  KEY `idx_events_device_user` (`device_id`,`user_id`),
  KEY `idx_events_measurement_device` (`measurement_id`,`device_id`),
  CONSTRAINT `fk_events_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_events_device_owner` FOREIGN KEY (`device_id`, `user_id`) REFERENCES `devices` (`id`, `user_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk_events_measurement` FOREIGN KEY (`measurement_id`) REFERENCES `measurements` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_events_measurement_device` FOREIGN KEY (`measurement_id`, `device_id`) REFERENCES `measurements` (`id`, `device_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk_events_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_events_countdown` CHECK ((`countdown_seconds` > 0)),
  CONSTRAINT `chk_events_deadline` CHECK ((`deadline_at` >= `created_at`)),
  CONSTRAINT `chk_events_resolution_time` CHECK (((`resolved_at` is null) or (`resolved_at` >= `created_at`))),
  CONSTRAINT `chk_events_status` CHECK ((`status` in (_utf8mb4'pending',_utf8mb4'cancelled',_utf8mb4'escalated',_utf8mb4'resolved'))),
  CONSTRAINT `chk_events_type` CHECK ((`event_type` in (_utf8mb4'fall',_utf8mb4'high_heart_rate',_utf8mb4'low_heart_rate',_utf8mb4'low_spo2',_utf8mb4'high_stress',_utf8mb4'manual_sos')))
) ENGINE=InnoDB AUTO_INCREMENT=4 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `fall_thresholds`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `fall_thresholds` (
  `user_id` bigint unsigned NOT NULL,
  `activity_code` varchar(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_cs NOT NULL,
  `freefall_threshold_mps2` decimal(10,4) NOT NULL,
  `impact_threshold_mps2` decimal(10,4) NOT NULL,
  `still_std_threshold_mps2` decimal(10,4) NOT NULL,
  `still_duration_ms` int unsigned NOT NULL,
  `config_version` int unsigned NOT NULL DEFAULT '1',
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`user_id`,`activity_code`),
  CONSTRAINT `fk_fall_thresholds_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_fall_thresholds_accel` CHECK (((`freefall_threshold_mps2` > 0) and (`impact_threshold_mps2` > `freefall_threshold_mps2`) and (`still_std_threshold_mps2` > 0))),
  CONSTRAINT `chk_fall_thresholds_activity` CHECK ((`activity_code` in (_utf8mb4'rest',_utf8mb4'slow_walk',_utf8mb4'fast_walk',_utf8mb4'sit_stand',_utf8mb4'carry_swing',_utf8mb4'stairs',_utf8mb4'soft_surface_drop',_utf8mb4'sudden_direction_change',_utf8mb4'safe_fall_test'))),
  CONSTRAINT `chk_fall_thresholds_duration` CHECK ((`still_duration_ms` between 1 and 60000)),
  CONSTRAINT `chk_fall_thresholds_version` CHECK ((`config_version` >= 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `measurements`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `measurements` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `device_id` bigint unsigned NOT NULL,
  `sample_id` varchar(64) NOT NULL,
  `measured_at` datetime(3) NOT NULL,
  `received_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `heart_rate_bpm` decimal(6,2) DEFAULT NULL,
  `spo2_percent` decimal(5,2) DEFAULT NULL,
  `gsr_raw` int unsigned DEFAULT NULL,
  `stress_index` decimal(8,3) DEFAULT NULL,
  `movement` varchar(32) NOT NULL DEFAULT 'unknown',
  `wear_detected` tinyint(1) DEFAULT NULL,
  `heart_rate_valid` tinyint(1) NOT NULL DEFAULT '0',
  `spo2_valid` tinyint(1) NOT NULL DEFAULT '0',
  `gsr_valid` tinyint(1) NOT NULL DEFAULT '0',
  `stress_valid` tinyint(1) NOT NULL DEFAULT '0',
  `gsr_change_pct` decimal(7,2) DEFAULT NULL,
  `gsr_baseline_valid` tinyint(1) NOT NULL DEFAULT '0',
  `fall_candidate` tinyint(1) NOT NULL DEFAULT '0',
  `severity_level` tinyint unsigned DEFAULT NULL,
  `activity_code` varchar(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_cs DEFAULT NULL,
  `config_version` int unsigned DEFAULT NULL,
  `accel_x_mps2` decimal(10,4) DEFAULT NULL,
  `accel_y_mps2` decimal(10,4) DEFAULT NULL,
  `accel_z_mps2` decimal(10,4) DEFAULT NULL,
  `accel_magnitude_mps2` decimal(10,4) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_measurements_sample` (`device_id`,`sample_id`),
  UNIQUE KEY `uq_measurements_id_device` (`id`,`device_id`),
  KEY `idx_measurements_device_time` (`device_id`,`measured_at`),
  CONSTRAINT `fk_measurements_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_measurements_flags` CHECK ((((`wear_detected` is null) or (`wear_detected` in (0,1))) and (`heart_rate_valid` in (0,1)) and (`spo2_valid` in (0,1)) and (`gsr_valid` in (0,1)) and (`stress_valid` in (0,1)))),
  CONSTRAINT `chk_measurements_spo2` CHECK ((`spo2_percent` between 0 and 100)),
  CONSTRAINT `chk_measurements_v2_accel_magnitude` CHECK ((`accel_magnitude_mps2` >= 0)),
  CONSTRAINT `chk_measurements_v2_activity` CHECK ((`activity_code` in (_utf8mb4'rest',_utf8mb4'slow_walk',_utf8mb4'fast_walk',_utf8mb4'sit_stand',_utf8mb4'carry_swing',_utf8mb4'stairs',_utf8mb4'soft_surface_drop',_utf8mb4'sudden_direction_change',_utf8mb4'safe_fall_test'))),
  CONSTRAINT `chk_measurements_v2_flags` CHECK (((`gsr_baseline_valid` in (0,1)) and (`fall_candidate` in (0,1)))),
  CONSTRAINT `chk_measurements_v2_gsr_change` CHECK (((`gsr_change_pct` is null) or ((`gsr_baseline_valid` = 1) and (`gsr_valid` = 1)))),
  CONSTRAINT `chk_measurements_v2_hr` CHECK ((((`heart_rate_bpm` is null) or (`heart_rate_bpm` > 0)) and ((`heart_rate_valid` = 1) or (`heart_rate_bpm` is null)))),
  CONSTRAINT `chk_measurements_v2_severity` CHECK ((`severity_level` in (0,1,2))),
  CONSTRAINT `chk_measurements_v2_spo2_validity` CHECK (((`spo2_valid` = 1) or (`spo2_percent` is null))),
  CONSTRAINT `chk_measurements_v2_version` CHECK ((`config_version` >= 1)),
  CONSTRAINT `chk_measurements_valid_values` CHECK ((((`heart_rate_valid` = 0) or (`heart_rate_bpm` is not null)) and ((`spo2_valid` = 0) or (`spo2_percent` is not null)) and ((`gsr_valid` = 0) or (`gsr_raw` is not null) or ((`gsr_change_pct` is not null) and (`gsr_baseline_valid` = 1))) and ((`stress_valid` = 0) or (`stress_index` is not null))))
) ENGINE=InnoDB AUTO_INCREMENT=10 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `notifications`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `notifications` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `event_id` bigint unsigned NOT NULL,
  `recipient_user_id` bigint unsigned DEFAULT NULL,
  `recipient_contact_id` bigint unsigned DEFAULT NULL,
  `title` varchar(200) NOT NULL,
  `message` varchar(1000) NOT NULL,
  `type` varchar(32) NOT NULL,
  `channel` varchar(16) NOT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'queued',
  `sent_at` datetime(3) DEFAULT NULL,
  `read_at` datetime(3) DEFAULT NULL,
  `provider_message_id` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk_notifications_event` (`event_id`),
  KEY `fk_notifications_contact` (`recipient_contact_id`),
  KEY `idx_notifications_recipient` (`recipient_user_id`,`id`),
  KEY `idx_notifications_status` (`status`,`id`),
  CONSTRAINT `fk_notifications_contact` FOREIGN KEY (`recipient_contact_id`) REFERENCES `contacts` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_notifications_event` FOREIGN KEY (`event_id`) REFERENCES `events` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_notifications_user` FOREIGN KEY (`recipient_user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_notifications_channel` CHECK ((`channel` in (_utf8mb4'push',_utf8mb4'sms'))),
  CONSTRAINT `chk_notifications_push_user` CHECK (((`channel` <> _utf8mb4'push') or (`recipient_user_id` is not null))),
  CONSTRAINT `chk_notifications_recipient` CHECK (((`recipient_user_id` is not null) or (`recipient_contact_id` is not null))),
  CONSTRAINT `chk_notifications_status` CHECK ((`status` in (_utf8mb4'queued',_utf8mb4'sending',_utf8mb4'sent',_utf8mb4'delivered',_utf8mb4'failed',_utf8mb4'cancelled'))),
  CONSTRAINT `chk_notifications_type` CHECK ((`type` in (_utf8mb4'countdown',_utf8mb4'emergency')))
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `push_tokens`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `push_tokens` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `provider` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `platform` varchar(16) NOT NULL,
  `installation_id` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `token` text NOT NULL,
  `token_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT '0',
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  `last_registered_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `last_used_at` datetime(3) DEFAULT NULL,
  `revoked_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_push_tokens_installation` (`provider`,`installation_id`),
  UNIQUE KEY `uq_push_tokens_hash` (`provider`,`token_hash`),
  KEY `idx_push_tokens_user_active` (`user_id`,`is_active`),
  CONSTRAINT `fk_push_tokens_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_push_tokens_active` CHECK ((`is_active` in (0,1))),
  CONSTRAINT `chk_push_tokens_hash` CHECK (((char_length(`token_hash`) = 64) and (not(regexp_like(`token_hash`,_utf8mb4'[^0-9a-f]'))))),
  CONSTRAINT `chk_push_tokens_installation` CHECK ((char_length(trim(`installation_id`)) > 0)),
  CONSTRAINT `chk_push_tokens_nonempty` CHECK ((char_length(trim(`token`)) > 0)),
  CONSTRAINT `chk_push_tokens_platform` CHECK ((`platform` in (_utf8mb4'android',_utf8mb4'ios'))),
  CONSTRAINT `chk_push_tokens_provider` CHECK ((char_length(trim(`provider`)) > 0)),
  CONSTRAINT `chk_push_tokens_revoked` CHECK (((`is_active` = 0) or (`revoked_at` is null)))
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `thresholds`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `thresholds` (
  `user_id` bigint unsigned NOT NULL,
  `min_heart_rate_bpm` decimal(6,2) DEFAULT NULL,
  `max_heart_rate_bpm` decimal(6,2) DEFAULT NULL,
  `min_spo2_percent` decimal(5,2) DEFAULT NULL,
  `fall_impact_threshold_g` decimal(10,4) DEFAULT NULL,
  `stress_threshold` decimal(8,3) DEFAULT NULL,
  `is_enabled` tinyint(1) NOT NULL DEFAULT '0',
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  `hr_critical_low_bpm` decimal(6,2) DEFAULT NULL,
  `hr_warning_low_bpm` decimal(6,2) DEFAULT NULL,
  `hr_warning_high_bpm` decimal(6,2) DEFAULT NULL,
  `hr_critical_high_bpm` decimal(6,2) DEFAULT NULL,
  `spo2_critical_low_percent` decimal(5,2) DEFAULT NULL,
  `spo2_warning_low_percent` decimal(5,2) DEFAULT NULL,
  `gsr_warning_delta_pct` decimal(7,2) DEFAULT NULL,
  `gsr_high_delta_pct` decimal(7,2) DEFAULT NULL,
  `config_version` int unsigned NOT NULL DEFAULT '1',
  PRIMARY KEY (`user_id`),
  CONSTRAINT `fk_thresholds_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_thresholds_enabled` CHECK ((`is_enabled` in (0,1))),
  CONSTRAINT `chk_thresholds_fall_impact` CHECK ((`fall_impact_threshold_g` > 0)),
  CONSTRAINT `chk_thresholds_hr_order` CHECK ((`min_heart_rate_bpm` < `max_heart_rate_bpm`)),
  CONSTRAINT `chk_thresholds_max_hr` CHECK ((`max_heart_rate_bpm` > 0)),
  CONSTRAINT `chk_thresholds_min_hr` CHECK ((`min_heart_rate_bpm` > 0)),
  CONSTRAINT `chk_thresholds_spo2` CHECK ((`min_spo2_percent` between 0 and 100)),
  CONSTRAINT `chk_thresholds_v2_enabled_complete` CHECK (((`is_enabled` = 0) or ((`hr_critical_low_bpm` is not null) and (`hr_warning_low_bpm` is not null) and (`hr_warning_high_bpm` is not null) and (`hr_critical_high_bpm` is not null) and (`spo2_critical_low_percent` is not null) and (`spo2_warning_low_percent` is not null) and (`gsr_warning_delta_pct` is not null) and (`gsr_high_delta_pct` is not null)))),
  CONSTRAINT `chk_thresholds_v2_gsr` CHECK (((`gsr_warning_delta_pct` >= 0) and (`gsr_high_delta_pct` > `gsr_warning_delta_pct`))),
  CONSTRAINT `chk_thresholds_v2_hr_order` CHECK (((`hr_critical_low_bpm` < `hr_warning_low_bpm`) and (`hr_warning_low_bpm` < `hr_warning_high_bpm`) and (`hr_warning_high_bpm` < `hr_critical_high_bpm`))),
  CONSTRAINT `chk_thresholds_v2_hr_positive` CHECK (((`hr_critical_low_bpm` > 0) and (`hr_warning_low_bpm` > 0) and (`hr_warning_high_bpm` > 0) and (`hr_critical_high_bpm` > 0))),
  CONSTRAINT `chk_thresholds_v2_spo2` CHECK (((`spo2_critical_low_percent` between 0 and 100) and (`spo2_warning_low_percent` between 0 and 100) and (`spo2_critical_low_percent` < `spo2_warning_low_percent`))),
  CONSTRAINT `chk_thresholds_v2_version` CHECK ((`config_version` >= 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `users`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `users` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `full_name` varchar(150) NOT NULL,
  `email` varchar(254) NOT NULL,
  `password_hash` varchar(255) NOT NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_email` (`email`),
  CONSTRAINT `chk_users_is_active` CHECK ((`is_active` in (0,1)))
) ENGINE=InnoDB AUTO_INCREMENT=3 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40103 SET TIME_ZONE=@OLD_TIME_ZONE */;

/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;
/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;
/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;
/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;
/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;
/*!40111 SET SQL_NOTES=@OLD_SQL_NOTES */;

-- Dump completed on 2026-12-02 14:26:49
