package com.manhwa.engine.loader

import android.os.Handler
import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.manhwa.engine.dto.ExtensionCrashDto
import dalvik.system.PathClassLoader
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Stands in for an extension: loaded below through an extension's class loader. */
class BrokenExtension {
    fun crashOnCoroutine(main: Boolean) {
        CoroutineScope(SupervisorJob() + if (main) Dispatchers.Main else Dispatchers.IO).launch { fail() }
    }

    fun crashOnThread(): Thread = Thread { fail() }.apply { start() }

    fun crashOnMainPost() {
        Handler(Looper.getMainLooper()).post { fail() }
    }

    fun runOutOfMemory() {
        Thread { throw OutOfMemoryError("boom") }.start()
    }

    private fun fail(): Nothing = throw IllegalStateException("boom")
}

/**
 * The guard decides by which class loader the crashing code came from, so these
 * load [BrokenExtension] from the test APK the way an extension's APK is, with
 * the app alone (which doesn't have the class) as the host.
 */
@RunWith(AndroidJUnit4::class)
class ExtensionCrashGuardTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val reported = CopyOnWriteArrayList<ExtensionCrashDto>()
    private val passedOn = CopyOnWriteArrayList<Throwable>()
    private var handled = CountDownLatch(1)
    private var original: Thread.UncaughtExceptionHandler? = null
    private lateinit var guard: ExtensionCrashGuard
    private lateinit var host: ClassLoader

    @Before
    fun install() {
        original = Thread.getDefaultUncaughtExceptionHandler()
        host = PathClassLoader(
            instrumentation.targetContext.applicationInfo.sourceDir,
            ClassLoader.getSystemClassLoader().parent,
        )
        guard = ExtensionCrashGuard(
            host = host,
            previous = { _, error ->
                passedOn.add(error)
                handled.countDown()
            },
        ) { crash ->
            reported.add(crash)
            handled.countDown()
        }
        Thread.setDefaultUncaughtExceptionHandler(guard)
    }

    @After
    fun restore() {
        Thread.setDefaultUncaughtExceptionHandler(original)
    }

    private fun extension(pkg: String): Any {
        val loader = ChildFirstPathClassLoader(
            instrumentation.context.applicationInfo.sourceDir,
            null,
            javaClass.classLoader!!,
        )
        guard.track(pkg, loader)
        val instance = loader.loadClass(BrokenExtension::class.java.name).getDeclaredConstructor().newInstance()
        assertTrue("loaded as an extension", instance.javaClass.classLoader === loader)
        return instance
    }

    private fun Any.call(name: String, vararg args: Boolean) {
        val types = Array<Class<*>>(args.size) { Boolean::class.javaPrimitiveType!! }
        javaClass.getMethod(name, *types).invoke(this, *args.toTypedArray())
        assertTrue("$name reached the handler", handled.await(5, TimeUnit.SECONDS))
    }

    private fun assertMainThreadRuns() {
        val ran = CountDownLatch(1)
        Handler(Looper.getMainLooper()).post { ran.countDown() }
        assertTrue("main thread still runs", ran.await(5, TimeUnit.SECONDS))
    }

    private fun assertContained(pkg: String) {
        assertEquals(listOf(pkg to false), reported.map { it.pkg to it.fatal })
        assertTrue("not passed on", passedOn.isEmpty())
        assertMainThreadRuns()
    }

    @Test
    fun containsACoroutine() {
        extension("ext.broken").call("crashOnCoroutine", false)
        assertContained("ext.broken")
    }

    @Test
    fun containsACoroutineOnTheMainThread() {
        extension("ext.broken").call("crashOnCoroutine", true)
        assertContained("ext.broken")
    }

    @Test
    fun containsAThread() {
        extension("ext.broken").call("crashOnThread")
        assertContained("ext.broken")
    }

    @Test
    fun keepsTheMainThreadGoingAfterAPost() {
        val extension = extension("ext.broken")
        extension.call("crashOnMainPost")
        assertContained("ext.broken")

        // And again: the restarted loop is guarded like the first one.
        reported.clear()
        handled = CountDownLatch(1)
        extension.call("crashOnMainPost")
        assertContained("ext.broken")
    }

    @Test
    fun passesOnTheAppsOwnCrashes() {
        extension("ext.idle")
        Thread { throw IllegalStateException("the app's own") }.start()
        assertTrue(handled.await(5, TimeUnit.SECONDS))
        assertEquals(listOf("the app's own"), passedOn.map { it.message })
        assertTrue(reported.isEmpty())
    }

    @Test
    fun passesOnOutOfMemory() {
        extension("ext.broken").call("runOutOfMemory")
        assertEquals(1, passedOn.size)
        assertTrue(reported.isEmpty())
    }

    @Test
    fun blamesNoOneForCodeTwoExtensionsShare() {
        extension("ext.other")
        val extension = extension("ext.broken")
        // Still contained, but nothing is reported, so wait for the thread.
        (extension.javaClass.getMethod("crashOnThread").invoke(extension) as Thread).join(5_000)
        assertTrue("not passed on", passedOn.isEmpty())
        assertTrue("nobody blamed", reported.isEmpty())
        assertMainThreadRuns()
    }
}
