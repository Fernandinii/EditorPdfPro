# Pliego 3.2.2 para Android

[Descargar Pliego.apk para Android](https://github.com/jceronch1/editor-pdf/releases/download/v3.2.2-android/Pliego.apk) · [Ver la pantalla del editor](Pliego-Android.png)

## Instalar y abrir

1. Abre **Pliego.apk** desde **Archivos** y pulsa **Actualizar** si ya tienes Pliego, o **Instalar** si es la primera vez. Si Android te lo pide, autoriza la instalación desde Archivos.
2. Busca un PDF en **Descargas**. Tócalo o mantén pulsado el archivo y elige **Abrir con → Pliego**. Selecciona **Solo una vez** para probar o **Siempre** para usar Pliego de forma predeterminada.
3. Si ya estás editando otro documento, Pliego te avisa cuando hay cambios pendientes. Pulsa **Cancelar** para continuar con tu edición o **Descartar y abrir** para cambiar de documento. Si el PDF que quieres abrir está protegido, escribe la contraseña cuando se solicite.

<img src="Pliego-Abrir-con.png" width="270" alt="El selector Abrir con de Android ofrece Pliego al tocar un PDF">

Si otra aplicación abre directamente los PDF, busca la opción **Abrir con** en el menú del archivo. También puedes quitar la preferencia anterior en **Ajustes → Aplicaciones → aplicación que abre los PDF → Abrir de forma predeterminada → Borrar valores predeterminados**. Los nombres pueden variar según el teléfono.

Al iniciar Pliego desde su icono verás el ejemplo de cuatro páginas. Toca la carpeta de la esquina superior derecha para elegir un archivo. Usa el selector inferior para pasar de página, separa dos dedos para ampliar y toca los cuatro cuadrados para mostrar u ocultar las herramientas.

El paquete ocupa 12,84 MB y admite la instalación desde Android 8.0. Mantén **Android System WebView** actualizado. Se probó en el emulador de Android 16. El rendimiento y el tamaño máximo de los archivos dependen de la memoria del dispositivo.

## Editar y guardar

- Toca un texto para escribir. El botón **Mostrar propiedades** abre los ajustes de tamaño, color, posición y alineación. Para agregar texto, pulsa la **T** y toca el lugar de la página.
- Toca una imagen para seleccionarla. Arrástrala para moverla o tira de una esquina para cambiar su tamaño. Usa **Eliminar imagen** en el panel de propiedades para quitarla.
- Para tablas y formularios, abre el panel de estructura, elige la página, revisa los campos o celdas y aplica los cambios. Algunas tablas necesitan selección manual.
- En un escaneo usa **OCR**. Elige español, inglés o los dos. Prueba **Fotografía o textura** si hay ruido y **Papel o degradado** si faltan caracteres pequeños. Comprueba el texto reconocido antes de guardarlo.
- Para unir, extraer, girar, numerar, comprimir, proteger o poner una marca de agua, toca la herramienta y **Aplicar al PDF**. También puedes comparar versiones o extraer texto.
- El botón azul guarda una copia en la ubicación que elijas. La flecha contigua ofrece **Guardar proyecto editable**, Word, Excel, TXT, PNG y JPG. La selección inicial abarca **Todo el documento**. Puedes elegir **Página actual** o escribir páginas específicas como `1-3, 5`. Varias imágenes se guardan juntas en un ZIP.

Guarda antes de salir o cambiar de aplicación. Para seguir editando en Android conserva el archivo **.pliego**. Para intercambiar el documento con otros dispositivos utiliza el PDF exportado. Los proyectos contienen el original y los cambios. La edición del texto de un escaneo reconstruye el fondo de forma aproximada y conserva la foto subyacente. Evita usarla para ocultar datos confidenciales.

### Ejemplo en Android

A la izquierda está el documento de práctica. A la derecha se ve la copia que se guardó y se volvió a abrir, con el título nuevo y la foto reducida y desplazada.

<img src="Pliego-Android.png" width="300" alt="Antes de editar el PDF"> <img src="Pliego-Editado.png" width="300" alt="Copia guardada y abierta en el teléfono">

## Asistente opcional

La edición, el OCR y la conversión funcionan en el teléfono sin un servidor de escritorio. Solo el asistente necesita conectarse a un motor de IA.

- **Ollama**. Toca el botón de destellos, selecciona Ollama e introduce la IPv4 privada del PC que ejecuta el servicio. El teléfono debe tener acceso al puerto 11434 en la misma red de confianza. Pulsa **Actualizar modelos** y elige un modelo local de conversación. La dirección 127.0.0.1 apunta al teléfono. Las conexiones locales usan HTTP sin cifrar. Revisa el destino y el texto antes de confirmar.
- **Nube**. Selecciona OpenAI, Claude, Gemini, DeepSeek u OpenRouter, escribe tu clave de API y elige un modelo disponible en tu cuenta. Los modelos de Ollama marcados como remotos también usan la nube. El asistente pide confirmación para enviar el texto. Pueden aplicarse cargos del proveedor.

## Alcance

Los PDF con firma digital requieren una copia sin firmar. Los permisos de edición, las fuentes disponibles, los objetos superpuestos y los campos de formulario especiales pueden limitar la edición. Una imagen que forma parte de un escaneo completo no se puede separar como un objeto independiente. Revisa la vista previa en documentos con diseño complejo. Para conservar la apariencia en Word elige **Conservar diseño de cada página**.

## Compilar en Windows

Usa PowerShell 7, Node.js 22 reciente, JDK 21 y Android SDK con plataforma 36 y Build Tools 36.1.0. Desde la raíz del proyecto ejecuta

```powershell
npm.cmd ci
.\android\build.ps1
```

El script compila la versión móvil del editor, añade los recursos locales, alinea y firma **dist/Pliego.apk** y comprueba la firma. Para depurar la vista web usa el parámetro `-DebugWebView` y el archivo separado **Pliego-debug.apk**. La versión de distribución desactiva esa opción.

**Conserva una copia privada de android/.signing** con el certificado y su contraseña para firmar futuras actualizaciones. Esta carpeta está excluida del repositorio y del APK.

El código móvil está en [src/mobile](../src/mobile) y la integración con Android en [android/src](src). El selector usa el [sistema de documentos de Android](https://developer.android.com/training/data-storage/shared/documents-files). El motor de PDF usa [MuPDF.js](https://mupdf.readthedocs.io/en/latest/reference/javascript/types/PDFDocument.html) y el reconocimiento usa [Tesseract.js con archivos locales](https://github.com/naptha/tesseract.js/blob/master/docs/local-installation.md). El paquete incluye los avisos de las dependencias en `assets/licenses` y el de los idiomas en `assets/ocr/LICENSE`. MuPDF.js se distribuye bajo AGPL o licencia comercial. Consulta su [código fuente](https://github.com/ArtifexSoftware/mupdf.js) y la [licencia de MuPDF](https://github.com/ArtifexSoftware/mupdf.js/blob/master/LICENSE).



## Repetir la prueba en el emulador

Instala la versión de depuración en un emulador de pruebas, espera a que aparezca el documento de ejemplo y conecta el puerto local al proceso de Pliego. Sustituye el identificador de ejemplo por el del emulador que muestra `adb devices`.

```powershell
$dispositivo = 'emulator-5586'
$procesoPliego = (adb -s $dispositivo shell pidof io.github.jceronch1.pliego).Trim()
adb -s $dispositivo forward tcp:19443 localabstract:webview_devtools_remote_$procesoPliego
try { node android/smoke.mjs }
finally { adb -s $dispositivo forward --remove tcp:19443 }
```

La prueba usa solo los ejemplos incluidos y una imagen de texto generada en memoria. Comprueba los cambios en texto, imágenes, formularios, tablas, orientación, numeración, protección, compresión, OCR y exportación. Las consultas a modelos de IA se verifican por separado.
