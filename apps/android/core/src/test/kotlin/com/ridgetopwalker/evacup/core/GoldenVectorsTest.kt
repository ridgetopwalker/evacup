/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core

import org.junit.jupiter.api.Assertions.fail
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.TestFactory
import java.io.File

/**
 * JUnit 5 entry point for ./gradlew :core:test.
 * Exposes every shared golden vector case and crypto/progress test as an
 * individual dynamic JUnit test so failures pinpoint the exact vector ID.
 */
class GoldenVectorsTest {
    private fun fixturesDir(): File {
        val configured = System.getProperty("evacup.fixtures.dir")
        return if (configured != null) File(configured) else File("../../fixtures").canonicalFile
    }

    @TestFactory
    fun sharedGoldenVectors(): List<DynamicTest> {
        val outcomes = GoldenVectorHarness.runAllGoldenVectors(fixturesDir())
        return outcomes.map { outcome ->
            DynamicTest.dynamicTest("[" + outcome.suite + "] " + outcome.id) {
                if (!outcome.passed) fail<Unit>(outcome.error ?: "Failed")
            }
        }
    }

    @TestFactory
    fun packCryptoAndRouteProgress(): List<DynamicTest> {
        val outcomes = GoldenVectorHarness.runCryptoAndProgressTests()
        return outcomes.map { outcome ->
            DynamicTest.dynamicTest("[" + outcome.suite + "] " + outcome.id) {
                if (!outcome.passed) fail<Unit>(outcome.error ?: "Failed")
            }
        }
    }
}
