/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 *
 * Pure Kotlin/JVM :core module.
 * Zero Android dependencies and zero external runtime libraries so every
 * geometry, CAP/NWS, rules, pack-verification, safety-invariant, and routing
 * algorithm runs identically on JVM CI, unit tests, and Android devices.
 */
plugins {
    alias(libs.plugins.kotlin.jvm)
}

kotlin {
    jvmToolchain(17)
}

dependencies {
    testImplementation(libs.junit.jupiter)
    testRuntimeOnly(libs.junit.platform.launcher)
    // ML-DSA-65 verification for hybrid golden vectors. Runtime apps inject the
    // same BouncyCastle provider already bundled in :app.
    testImplementation(libs.bouncycastle.bcprov)
}

tasks.test {
    useJUnitPlatform()
    // Point golden vector tests at the shared repository fixtures directory.
    systemProperty("evacup.fixtures.dir", rootProject.projectDir.resolve("../../fixtures").canonicalPath)
}
