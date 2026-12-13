package com.unelora.companion.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.unelora.companion.Session

@Composable
fun UneloraRoot(session: Session, incomingLink: String?, onLinkUsed: () -> Unit) {
    val ui by session.ui.collectAsStateWithLifecycle()
    UneloraTheme {
        if (ui.paired) {
            HomeScreen(session, ui)
        } else {
            PairScreen(session, ui, incomingLink, onLinkUsed)
        }
    }
}
