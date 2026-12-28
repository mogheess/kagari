package com.manhwa.engine.loader

import android.content.Context
import android.os.Looper
import android.util.Log
import com.manhwa.engine.dto.ExtensionCrashDto
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.lang.ref.WeakReference
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Keeps one broken extension from closing the whole app.
 *
 * Calls the app makes into an extension are guarded where they're made. An
 * exception on a coroutine, thread or main-thread post the extension started
 * itself has no caller to catch it: it reaches the default handler, which kills
 * the process. This handler sits in front of that one, and stops there when the
 * exception came out of an extension's code. Everything else goes on to
 * [previous], so the app's own crashes stay crashes.
 */
class ExtensionCrashGuard(
    private val host: ClassLoader,
    private val previous: Thread.UncaughtExceptionHandler?,
    private val report: (ExtensionCrashDto) -> Unit,
) : Thread.UncaughtExceptionHandler {

    private class Tracked(val pkg: String, loader: ChildFirstPathClassLoader) {
        val loader = WeakReference(loader)
    }

    // Reloading extensions makes new loaders while work started from the old
    // ones may still be running, so old ones stay for as long as they live.
    private val tracked = CopyOnWriteArrayList<Tracked>()

    fun track(pkg: String, loader: ChildFirstPathClassLoader) {
        tracked.removeAll { it.loader.get() == null }
        tracked.add(Tracked(pkg, loader))
    }

    override fun uncaughtException(thread: Thread, error: Throwable) {
        // Out of memory is the whole process's problem, whoever asked last.
        val outOfMemory = causes(error).any { it is OutOfMemoryError }
        val culprits = if (outOfMemory) emptySet() else runCatching { culprits(error) }.getOrDefault(emptySet())
        if (culprits.isEmpty()) {
            previous?.uncaughtException(thread, error)
            return
        }

        val onMain = thread === Looper.getMainLooper().thread
        // A coroutine hands its exception over from inside the main loop, which
        // carries on once this returns. Otherwise the exception ended the loop.
        val loopEnded = onMain && Thread.currentThread().stackTrace.none { it.isLooperLoop() }
        val fatal = loopEnded && !postedByExtension(error)
        Log.e(TAG, "${if (fatal) "Fatal" else "Contained"} crash in ${culprits.joinToString()} on ${thread.name}", error)
        // Code several extensions carry a copy of can't be pinned on one.
        culprits.singleOrNull()?.let { pkg ->
            runCatching { report(ExtensionCrashDto(pkg, error.toString(), fatal)) }
        }

        if (fatal) {
            previous?.uncaughtException(thread, error)
        } else if (loopEnded) {
            restartMainLoop(thread)
        }
    }

    /**
     * Runs the main loop again after a task the extension posted ended it.
     * Nothing else was on the stack, so nothing of the app's was cut short.
     */
    private fun restartMainLoop(thread: Thread) {
        try {
            Looper.loop()
        } catch (next: Throwable) {
            uncaughtException(thread, next)
        }
    }

    /** Whether the main loop was running the extension's own task, not the app's or Android's. */
    private fun postedByExtension(error: Throwable): Boolean {
        val frames = error.stackTrace
        val dispatch = frames.indexOfFirst { it.className == "android.os.Handler" && it.methodName == "handleCallback" }
        if (dispatch <= 0) return false
        val task = frames[dispatch - 1].className
        return tracked.any { it.loader.get()?.owns(task) == true }
    }

    /**
     * The extension(s) whose code [error] came out of: those that own the most
     * classes in its stack traces. More than one means the frames are all from
     * library code they each carry a copy of.
     */
    private fun culprits(error: Throwable): Set<String> {
        val classes = causes(error)
            .flatMap { e -> sequenceOf(e.javaClass.name) + e.stackTrace.asSequence().map { it.className } }
            .toSet()
        val owned = HashMap<String, Int>()
        for (extension in tracked) {
            val loader = extension.loader.get() ?: continue
            val count = classes.count { loader.owns(it) }
            if (count > 0) owned[extension.pkg] = maxOf(count, owned[extension.pkg] ?: 0)
        }
        val most = owned.values.maxOrNull() ?: return emptySet()
        return owned.filterValues { it == most }.keys
    }

    /**
     * Whether a class in a stack trace is the extension's. Traces only have
     * names, and an extension can carry its own copy of a library the app also
     * has, so a name the app knows says nothing.
     */
    private fun ChildFirstPathClassLoader.owns(className: String): Boolean =
        hasDefined(className) && !hostHas(className)

    private fun hostHas(className: String): Boolean =
        try {
            Class.forName(className, false, host)
            true
        } catch (_: ClassNotFoundException) {
            false
        } catch (_: LinkageError) {
            true
        }

    private fun causes(error: Throwable): Sequence<Throwable> = generateSequence(error) { it.cause }.take(MAX_CAUSES)

    private fun StackTraceElement.isLooperLoop(): Boolean =
        className == "android.os.Looper" && methodName == "loop"

    companion object {
        private const val TAG = "ExtensionCrashGuard"
        private const val MAX_CAUSES = 10
        private const val PREFS = "extension_crashes"
        private const val KEY_CRASHES = "crashes"
        private const val MAX_KEPT = 20

        private val json = Json { ignoreUnknownKeys = true }
        private val lock = Any()

        @Volatile private var installed: ExtensionCrashGuard? = null

        /** Told when there's something new for [take]. */
        @Volatile var listener: (() -> Unit)? = null

        fun install(context: Context) {
            val app = context.applicationContext ?: context
            val guard = ExtensionCrashGuard(
                host = ExtensionCrashGuard::class.java.classLoader!!,
                previous = Thread.getDefaultUncaughtExceptionHandler(),
            ) { crash ->
                save(app, crash)
                listener?.invoke()
            }
            installed = guard
            Thread.setDefaultUncaughtExceptionHandler(guard)
        }

        /** Has the installed guard recognise code loaded by [loader] as [pkg]'s. */
        fun track(pkg: String, loader: ChildFirstPathClassLoader) {
            installed?.track(pkg, loader)
        }

        /** Crashes since last asked, including one that closed the app. Empties the list. */
        fun take(context: Context): List<ExtensionCrashDto> = synchronized(lock) {
            val crashes = read(context)
            if (crashes.isNotEmpty()) prefs(context).edit().remove(KEY_CRASHES).apply()
            crashes
        }

        private fun save(context: Context, crash: ExtensionCrashDto) = synchronized(lock) {
            val next = (read(context).filterNot { it.pkg == crash.pkg && it.fatal == crash.fatal } + crash).takeLast(MAX_KEPT)
            // Written now: after a fatal one the process has no later.
            prefs(context).edit().putString(KEY_CRASHES, json.encodeToString(next)).commit()
        }

        private fun read(context: Context): List<ExtensionCrashDto> {
            val raw = prefs(context).getString(KEY_CRASHES, null) ?: return emptyList()
            return runCatching { json.decodeFromString<List<ExtensionCrashDto>>(raw) }.getOrDefault(emptyList())
        }

        private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    }
}
