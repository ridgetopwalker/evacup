/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 *
 * Root Gradle settings for the native Android port of EvacUp.
 * Keeping :core as a pure Kotlin/JVM module lets us run all 120 shared golden
 * test vectors in seconds without needing an Android emulator or SDK.
 */
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "evacup-android"
include(":core")
include(":app")
