<!-- Enter on a tick box presses its form's first button, even inside a closed panel.
     Put this first in any form with a consequence, and give its real buttons a `verb`: it submits no action, which the
     server answers with a hint. A disabled button is no use, browsers skip it. -->
<button hidden name="verb" value="">Choose an action</button>

<style>
	/* `hidden` alone loses to the display that app.css gives every button. */
	button {
		display: none;
	}
</style>
