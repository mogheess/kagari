package com.manhwa.updates

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.manhwa.engine.dto.ChapterDto
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

/** The closed-app check has to read the numbers the app saved the way the app wrote them. */
@RunWith(AndroidJUnit4::class)
class LibraryUpdateWorkerTest {
    private fun chapter(number: Number, url: String, group: String?, name: String = "Ch. $number") = ChapterDto(
        sourceId = "1",
        mangaUrl = "/m",
        url = url,
        name = name,
        chapterNumber = number.toFloat(),
        scanlator = group,
        dateUpload = 0,
    )

    @Test
    fun aNewLinkForAKnownChapterIsNotNew() {
        val known = mapOf("unofficial" to listOf("310", "343.1", "Extra"), "official" to listOf("310"))
        val listed = listOf(
            chapter(347, "/new", "unofficial"),
            chapter(343.1, "/relinked", "unofficial"),
            chapter(310, "/relinked-too", " unofficial\u200B"),
            chapter(-1, "/relinked-extra", "unofficial", name = "Extra"),
            chapter(311, "/other-group", "official"),
        )
        assertEquals(
            listOf("/new", "/other-group"),
            LibraryUpdateWorker.onlyNew(listed, listed, known).map { it.url },
        )
    }

    @Test
    fun aSecondCopyOfANumberIsNew() {
        val listed = listOf(chapter(5, "/part-2", null), chapter(5, "/part-1", null))
        assertEquals(
            listOf("/part-2"),
            LibraryUpdateWorker.onlyNew(listed.take(1), listed, mapOf("" to listOf("5"))).map { it.url },
        )
    }
}
