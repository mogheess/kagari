package com.manhwa.engine.web

import android.accessibilityservice.AccessibilityService
import android.app.Activity
import android.content.Intent
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The WebView reports, on close, whether the user came back with a new
 * Cloudflare clearance; screens retry only then. A local server stands in for
 * the site: its page sets `cf_clearance` (as passing a challenge would) or not.
 */
@RunWith(AndroidJUnit4::class)
class SourceWebViewActivityTest {

    private lateinit var server: MockWebServer

    @Before
    fun setUp() {
        CookieManager.getInstance().removeAllCookies(null)
        CookieManager.getInstance().flush()
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        server.close()
    }

    private fun serve(setCookie: String?) {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val builder = MockResponse.Builder()
                    .code(200)
                    .addHeader("Content-Type", "text/html")
                    .body("<html><body>site</body></html>")
                if (setCookie != null) builder.addHeader("Set-Cookie", setCookie)
                return builder.build()
            }
        }
    }

    /** Opens the page, waits until it has loaded, closes it, returns the reported result. */
    private fun openAndClose(
        url: String,
        close: (ActivityScenario<SourceWebViewActivity>) -> Unit = { it.onActivity { a -> a.finish() } },
        loaded: () -> Boolean,
    ): Boolean {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val intent = Intent(context, SourceWebViewActivity::class.java)
            .putExtra(SourceWebViewActivity.EXTRA_URL, url)
        val scenario = ActivityScenario.launchActivityForResult<SourceWebViewActivity>(intent)
        val deadline = System.currentTimeMillis() + 10_000
        while (!loaded() && System.currentTimeMillis() < deadline) Thread.sleep(100)
        close(scenario)
        val result = scenario.result
        assertEquals(Activity.RESULT_OK, result.resultCode)
        assertNotNull(result.resultData)
        return result.resultData.getBooleanExtra(SourceWebViewActivity.RESULT_CLEARED, false)
    }

    @Test
    fun reportsANewClearance() {
        serve("cf_clearance=passed; Path=/")
        val url = server.url("/manga/1").toString()
        val cleared = openAndClose(url) { SourceWebViewActivity.clearanceFor(url) != null }
        assertEquals(true, cleared)
    }

    /** A touch on the screen itself: a button under the status bar never gets one. */
    private fun tap(
        scenario: ActivityScenario<SourceWebViewActivity>,
        target: (SourceWebViewActivity) -> View,
    ) {
        var x = 0f
        var y = 0f
        scenario.onActivity { activity ->
            val view = target(activity)
            val at = IntArray(2).also(view::getLocationOnScreen)
            x = at[0] + view.width / 2f
            y = at[1] + view.height / 2f
        }
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        val start = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val event = MotionEvent.obtain(start, SystemClock.uptimeMillis(), action, x, y, 0)
            event.source = InputDevice.SOURCE_TOUCHSCREEN
            automation.injectInputEvent(event, true)
            event.recycle()
        }
    }

    private fun tapDone(scenario: ActivityScenario<SourceWebViewActivity>) = tap(scenario) { activity ->
        val found = ArrayList<View>()
        activity.window.decorView.findViewsWithText(found, "Done", View.FIND_VIEWS_WITH_TEXT)
        found.single()
    }

    @Test
    fun tappingDoneReportsANewClearance() {
        serve("cf_clearance=passed; Path=/")
        val url = server.url("/manga/1").toString()
        val cleared = openAndClose(url, ::tapDone) { SourceWebViewActivity.clearanceFor(url) != null }
        assertEquals(true, cleared)
    }

    /**
     * Back as the system sends it. Android 16 stopped delivering it through
     * `onBackPressed()`, so calling that here would prove nothing.
     */
    private fun pressBack() {
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        assertTrue(automation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK))
    }

    private fun webViewOf(activity: Activity): WebView {
        val root = activity.findViewById<ViewGroup>(android.R.id.content).getChildAt(0) as ViewGroup
        return (0 until root.childCount).map(root::getChildAt).filterIsInstance<WebView>().single()
    }

    private fun waitUntil(
        scenario: ActivityScenario<SourceWebViewActivity>,
        what: String,
        condition: (WebView) -> Boolean,
    ) {
        val deadline = System.currentTimeMillis() + 10_000
        var met = false
        while (!met && System.currentTimeMillis() < deadline) {
            scenario.onActivity { met = it.hasWindowFocus() && condition(webViewOf(it)) }
            if (!met) Thread.sleep(100)
        }
        assertTrue("never happened: $what", met)
        // The screen hears about a page just after the WebView has it.
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
    }

    private fun waitForPage(
        scenario: ActivityScenario<SourceWebViewActivity>,
        url: String,
        hasHistory: Boolean,
    ) = waitUntil(scenario, "$url shown, history: $hasHistory") {
        it.url == url && it.progress == 100 && it.canGoBack() == hasHistory
    }

    @Test
    fun backReturnsToThePreviousPageAndThenCloses() {
        serve("cf_clearance=passed; Path=/")
        val first = server.url("/manga/1").toString()
        val second = server.url("/manga/2").toString()
        val cleared = openAndClose(
            first,
            close = { scenario ->
                waitForPage(scenario, first, hasHistory = false)
                scenario.onActivity { webViewOf(it).loadUrl(second) }
                waitForPage(scenario, second, hasHistory = true)
                pressBack()
                waitForPage(scenario, first, hasHistory = false)
                pressBack()
            },
        ) { SourceWebViewActivity.clearanceFor(first) != null }
        assertEquals(true, cleared)
    }

    /**
     * The WebView skips pages a script added until the user touches the page,
     * then offers them again without any navigation to announce it.
     */
    @Test
    fun backReturnsToAPageThatOnlyATapMadeReachable() {
        serve("cf_clearance=passed; Path=/")
        val first = server.url("/manga/1").toString()
        val added = server.url("/manga/1/chapters").toString()
        val cleared = openAndClose(
            first,
            close = { scenario ->
                waitForPage(scenario, first, hasHistory = false)
                scenario.onActivity {
                    webViewOf(it).evaluateJavascript("history.pushState({}, '', '$added')", null)
                }
                waitUntil(scenario, "$added shown") { it.url == added }
                tap(scenario, ::webViewOf)
                waitForPage(scenario, added, hasHistory = true)
                pressBack()
                waitForPage(scenario, first, hasHistory = false)
                pressBack()
            },
        ) { SourceWebViewActivity.clearanceFor(first) != null }
        assertEquals(true, cleared)
    }

    @Test
    fun backWithoutHistoryClosesAndReportsANewClearance() {
        serve("cf_clearance=passed; Path=/")
        val url = server.url("/manga/1").toString()
        val cleared = openAndClose(
            url,
            close = { scenario ->
                waitForPage(scenario, url, hasHistory = false)
                pressBack()
            },
        ) { SourceWebViewActivity.clearanceFor(url) != null }
        assertEquals(true, cleared)
    }

    @Test
    fun reportsNothingWhenNoClearanceAppears() {
        serve(null)
        val url = server.url("/manga/1").toString()
        val cleared = openAndClose(url) { server.requestCount > 0 }
        assertEquals(false, cleared)
    }

    @Test
    fun anUnchangedClearanceIsNotNew() {
        val url = server.url("/manga/1").toString()
        CookieManager.getInstance().setCookie(url, "cf_clearance=old; Path=/")
        CookieManager.getInstance().flush()
        serve(null)
        val cleared = openAndClose(url) { server.requestCount > 0 }
        assertEquals(false, cleared)
    }
}
