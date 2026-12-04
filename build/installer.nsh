!macro customHeader
  RequestExecutionLevel user
!macroend

!macro customInstall
  ; Tworzy katalog na opcjonalny plik .env oraz cache modeli lokalnych
  CreateDirectory "$APPDATA\PhotoClip Pro"
!macroend
