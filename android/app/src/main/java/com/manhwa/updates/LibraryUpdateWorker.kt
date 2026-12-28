package com.manhwa.updates

import android.content.Context
import android.util.Log
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.manhwa.engine.EngineFacade
import com.manhwa.engine.dto.ChapterDto
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * Periodic new-chapters check that runs while the app is closed.
 *
 * It mirrors the in-app scan (`src/library/libraryUpdates.ts`) but only reads
 * that scan's state: the library and per-manga chapter snapshots come from
 * AsyncStorage, and what it finds goes into [BackgroundUpdates]' inbox, which the
 * app merges into the Updates feed and the snapshots when it next runs. Titles
 * the app hasn't baselined yet are left for it, so nothing old shows up as new.
 */
class LibraryUpdateWorker(context: Context, params: WorkerParameters) :
    CoroutineWorker(context, params) {

    @Serializable
    private data class Favorite(
        val sourceId: String,
        val url: String,
        val title: String,
        val thumbnailUrl: String? = null,
        val memo: String? = null,
    )

    private val json = Json { ignoreUnknownKeys = true }

    override suspend fun doWork(): Result {
        val context = applicationContext
        val storage = AsyncStorageReader(context)
        val favorites = storage.read(FAVORITES_KEY)
            ?.let { runCatching { json.decodeFromString<List<Favorite>>(it) }.getOrNull() }
            .orEmpty()
        if (favorites.isEmpty()) return Result.success()
        val snapshots = storage.read(SNAPSHOTS_KEY)
            ?.let { runCatching { json.decodeFromString<Map<String, List<String>>>(it) }.getOrNull() }
            .orEmpty()
        val hiddenGroups = storage.read(HIDDEN_SCANLATORS_KEY)
            ?.let { runCatching { json.decodeFromString<Map<String, List<String>>>(it) }.getOrNull() }
            .orEmpty()
        val knownChapters = storage.read(KNOWN_CHAPTERS_KEY)
            ?.let { runCatching { json.decodeFromString<Map<String, Map<String, List<String>>>>(it) }.getOrNull() }
            .orEmpty()
        val inbox = BackgroundUpdates.readInbox(context)

        val facade = EngineFacade.get(context)
        val installed = runCatching { facade.listSources().map { it.id }.toSet() }.getOrDefault(emptySet())
        val gate = Semaphore(SCAN_CONCURRENCY)

        val results = coroutineScope {
            favorites
                .filter { it.sourceId in installed }
                .map { fav ->
                    async {
                        gate.withPermit { check(facade, fav, snapshots, knownChapters, hiddenGroups, inbox) }
                    }
                }
                .awaitAll()
                .filterNotNull()
        }

        val found = results.map { it.first }
        if (found.isNotEmpty()) {
            BackgroundUpdates.addToInbox(context, found, results.associate { it.second })
            BackgroundUpdates.notify(context, found)
        }
        Log.i(TAG, "Checked ${favorites.size} titles, ${found.size} with new chapters")
        return Result.success()
    }

    /** New chapters for one title, with the urls to remember, or null. */
    private suspend fun check(
        facade: EngineFacade,
        fav: Favorite,
        snapshots: Map<String, List<String>>,
        knownChapters: Map<String, Map<String, List<String>>>,
        hiddenGroups: Map<String, List<String>>,
        inbox: BackgroundInbox,
    ): Pair<InboxUpdate, Pair<String, List<String>>>? {
        val key = "${fav.sourceId}\u0000${fav.url}"
        // Not baselined in the app yet: its whole backlog would look new.
        val previous = snapshots[key] ?: return null
        val chapters = try {
            facade.getChapters(fav.sourceId, fav.url, fav.memo)
        } catch (e: Throwable) {
            Log.w(TAG, "Skipping ${fav.title}: ${e.message}")
            return null
        }
        if (chapters.isEmpty()) return null
        val known = previous.toHashSet().apply { addAll(inbox.snapshots[key].orEmpty()) }
        // As on the title page: chapters from a group hidden on this title
        // don't count, unless hiding them would leave nothing.
        val hidden = hiddenGroups[key].orEmpty().toHashSet()
        val shown = if (hidden.isEmpty()) {
            chapters
        } else {
            chapters.filter { scanlatorOf(it) !in hidden }.ifEmpty { chapters }
        }
        val unseen = shown.filter { it.url !in known }
        val fresh = knownChapters[key]?.let { onlyNew(unseen, chapters, it) } ?: unseen
        if (fresh.isEmpty()) return null
        val newest = fresh.sortedWith(NEWEST_FIRST).first()
        val update = InboxUpdate(
            sourceId = fav.sourceId,
            mangaUrl = fav.url,
            title = fav.title,
            thumbnailUrl = fav.thumbnailUrl,
            newCount = fresh.size,
            latestChapterName = newest.name,
            latestChapterUrl = newest.url,
            foundAt = System.currentTimeMillis(),
        )
        return update to (key to fresh.map { it.url })
    }

    internal companion object {
        private const val TAG = "LibraryUpdateWorker"
        private const val FAVORITES_KEY = "@kagari/favorites/v1"
        private const val SNAPSHOTS_KEY = "@kagari/librarySnapshots/v1"
        /** `src/library/knownChapters.ts`: chapter numbers per scan group, per title. */
        private const val KNOWN_CHAPTERS_KEY = "@kagari/libraryKnownChapters/v1"
        /** `src/library/scanlatorFilters.ts`: hidden scan groups per title. */
        private const val HIDDEN_SCANLATORS_KEY = "@kagari/hidden-scanlators/v1"
        private val ZERO_WIDTH = Regex("[\u200B-\u200D\uFEFF]")

        /** A chapter's group as the app compares it (`src/utils/scanlator.ts`). */
        private fun scanlatorOf(chapter: ChapterDto): String =
            chapter.scanlator.orEmpty().replace(ZERO_WIDTH, "").trim()

        /** The number as the app writes it ("343", "343.5"), or the name without one. */
        private fun idOf(chapter: ChapterDto): String =
            if (chapter.chapterNumber >= 0) {
                chapter.chapterNumber.toString().toBigDecimal().stripTrailingZeros().toPlainString()
            } else {
                chapter.name
            }

        /**
         * The chapters among [unseen] that are new, not a known one under a new
         * link: those that make their group list a number more times than it
         * ever did. Same rule as `onlyNewChapters` in the app.
         */
        fun onlyNew(
            unseen: List<ChapterDto>,
            listed: List<ChapterDto>,
            known: Map<String, List<String>>,
        ): List<ChapterDto> {
            val extra = listed.groupingBy { scanlatorOf(it) to idOf(it) }.eachCount().toMutableMap()
            known.forEach { (group, ids) ->
                ids.forEach { id -> extra.computeIfPresent(group to id) { _, count -> count - 1 } }
            }
            return unseen.filter { chapter ->
                val key = scanlatorOf(chapter) to idOf(chapter)
                val left = extra[key] ?: 0
                if (left > 0) extra[key] = left - 1
                left > 0
            }
        }

        /** Same as the in-app scan: gentle on sources. */
        private const val SCAN_CONCURRENCY = 3

        /** Newest first: by chapter number when both have one, else by upload date (as in the app). */
        private val NEWEST_FIRST = Comparator<ChapterDto> { a, b ->
            if (a.chapterNumber >= 0 && b.chapterNumber >= 0 && a.chapterNumber != b.chapterNumber) {
                b.chapterNumber.compareTo(a.chapterNumber)
            } else {
                b.dateUpload.compareTo(a.dateUpload)
            }
        }
    }
}
