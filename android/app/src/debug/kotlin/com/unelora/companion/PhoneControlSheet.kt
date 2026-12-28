package com.unelora.companion

import android.app.Activity
import android.os.Bundle
import android.text.InputType
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout

/** A form for the instrumented tests of voice control, in debug builds only. */
class PhoneControlSheet : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        sent = 0
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 300, 40, 40)
            isFocusableInTouchMode = true
            addView(EditText(context).apply { hint = "Nombre" })
            addView(EditText(context).apply { inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD; setText("secreto") })
            addView(Button(context).apply { text = "Enviar"; isAllCaps = false; setOnClickListener { sent++ } })
        })
    }

    companion object { @Volatile var sent = 0 }
}
