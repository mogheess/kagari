package com.manhwa.engine.web

import android.content.Intent
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.webkit.WebView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The toolbar starts right below the status bar and the page ends right above
 * the navigation bar. That has to hold both where Android draws the app edge to
 * edge (15 and later) and where it already keeps the window between the bars,
 * where making room a second time would leave a gap.
 */
@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 30)
class SourceWebViewInsetsTest {

    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    @Test
    fun toolbarAndPageSitBetweenTheSystemBars() {
        val intent = Intent(instrumentation.targetContext, SourceWebViewActivity::class.java)
            .putExtra(SourceWebViewActivity.EXTRA_URL, "about:blank")
        ActivityScenario.launch<SourceWebViewActivity>(intent).use { scenario ->
            waitForLayout(scenario)
            scenario.onActivity { activity ->
                val decor = activity.window.decorView
                val bars = decor.rootWindowInsets.getInsets(
                    WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout(),
                )
                assertTrue("no status bar to test against", bars.top > 0)

                val root = rootOf(activity)
                val toolbar = root.getChildAt(0) as ViewGroup
                val done = toolbar.getChildAt(toolbar.childCount - 1)
                val ownPadding = (10 * activity.resources.displayMetrics.density).toInt()
                assertEquals("Done's top", bars.top + ownPadding, topOf(done))

                val page = pageOf(root)
                assertEquals("page's bottom", decor.height - bars.bottom, topOf(page) + page.height)
            }
        }
    }

    private fun waitForLayout(scenario: ActivityScenario<SourceWebViewActivity>) {
        val deadline = System.currentTimeMillis() + 10_000
        var laidOut = false
        while (!laidOut && System.currentTimeMillis() < deadline) {
            instrumentation.waitForIdleSync()
            scenario.onActivity { laidOut = pageOf(rootOf(it)).run { height > 0 && !isLayoutRequested } }
            if (!laidOut) Thread.sleep(100)
        }
        assertTrue("the screen was never laid out", laidOut)
    }

    private fun rootOf(activity: SourceWebViewActivity): ViewGroup =
        activity.findViewById<ViewGroup>(android.R.id.content).getChildAt(0) as ViewGroup

    private fun pageOf(root: ViewGroup): View =
        (0 until root.childCount).map(root::getChildAt).first { it is WebView }

    private fun topOf(view: View): Int = IntArray(2).also(view::getLocationInWindow)[1]
}
