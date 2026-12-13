package com.unelora.companion.core

internal fun fixture(name: String): String =
    requireNotNull(object {}.javaClass.classLoader.getResource("$name.json")) { "missing fixture $name.json" }.readText()
